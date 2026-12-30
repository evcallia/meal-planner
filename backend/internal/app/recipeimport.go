package app

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"image"
	_ "image/jpeg" // registers the decoder for image.DecodeConfig
	"io"
	"log"
	"mime"
	"mime/multipart"
	"net/http"
	"strings"
	"syscall"
	"time"
	"unicode/utf8"

	"mealplanner/internal/httpx"
	"mealplanner/internal/mealie"
	"mealplanner/internal/recipeimport"
	"mealplanner/internal/session"
)

const (
	importMaxImages = 8
	importMaxImage  = 3584 << 10 // 3.5 MiB: base64 stays under the Claude per-image limit
	importMaxPixels = 40_000_000
	importMaxBook   = 100
	importMaxActive = 5
	importMinFree   = 1 << 30
	// importCatalogTimeout covers Mealie waking from scale-to-zero.
	importCatalogTimeout = 45 * time.Second
	// Body cap: all images plus slack for multipart framing and the book field.
	importBodyLimit = importMaxImages*importMaxImage + 1<<20
)

var crossOrigin = http.NewCrossOriginProtection()

// sameOrigin rejects cross-site browser requests: Sec-Fetch-Site decides when
// present, else Origin is compared to Host; header-less requests pass.
func sameOrigin(next func(http.ResponseWriter, *http.Request, *session.UserInfo)) func(http.ResponseWriter, *http.Request, *session.UserInfo) {
	return func(w http.ResponseWriter, r *http.Request, user *session.UserInfo) {
		if err := crossOrigin.Check(r); err != nil {
			httpx.Detail(w, http.StatusForbidden, "Cross-site request rejected")
			return
		}
		next(w, r, user)
	}
}

func statfsFree(path string) (uint64, error) {
	var st syscall.Statfs_t
	if err := syscall.Statfs(path, &st); err != nil {
		return 0, err
	}
	return uint64(st.Bavail) * uint64(st.Bsize), nil
}

func isTooLarge(err error) bool {
	var mb *http.MaxBytesError
	return errors.As(err, &mb)
}

// readImportForm streams the multipart body: repeated "images" file parts in
// order plus an optional "book" field. Returns an HTTP status for failures.
func readImportForm(r *http.Request) (images [][]byte, book string, status int, msg string) {
	mt, params, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || mt != "multipart/form-data" || params["boundary"] == "" {
		return nil, "", http.StatusBadRequest, "Expected multipart/form-data"
	}
	mr := multipart.NewReader(r.Body, params["boundary"])
	for {
		part, err := mr.NextPart()
		if err == io.EOF {
			break
		}
		if err != nil {
			if isTooLarge(err) {
				return nil, "", http.StatusRequestEntityTooLarge, "Upload too large"
			}
			return nil, "", http.StatusBadRequest, "Malformed multipart body"
		}
		switch part.FormName() {
		case "images":
			if len(images) >= importMaxImages {
				return nil, "", http.StatusBadRequest, "At most 8 images"
			}
			data, err := io.ReadAll(io.LimitReader(part, importMaxImage+1))
			if err != nil {
				if isTooLarge(err) {
					return nil, "", http.StatusRequestEntityTooLarge, "Upload too large"
				}
				return nil, "", http.StatusBadRequest, "Malformed multipart body"
			}
			if len(data) > importMaxImage {
				return nil, "", http.StatusRequestEntityTooLarge, fmt.Sprintf("Image larger than %.1f MB", float64(importMaxImage)/(1<<20))
			}
			images = append(images, data)
		case "book":
			data, err := io.ReadAll(io.LimitReader(part, 4*importMaxBook+1))
			if err != nil {
				if isTooLarge(err) {
					return nil, "", http.StatusRequestEntityTooLarge, "Upload too large"
				}
				return nil, "", http.StatusBadRequest, "Malformed multipart body"
			}
			book = strings.TrimSpace(string(data))
			if len(data) > 4*importMaxBook || utf8.RuneCountInString(book) > importMaxBook {
				return nil, "", http.StatusBadRequest, "book must be at most 100 characters"
			}
		}
	}
	return images, book, 0, ""
}

// validImportJPEG requires JPEG magic bytes, a decodable header and a pixel
// count within the limit; DecodeConfig does not decode the pixels.
func validImportJPEG(data []byte) bool {
	if http.DetectContentType(data) != "image/jpeg" {
		return false
	}
	cfg, format, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || format != "jpeg" || cfg.Width <= 0 || cfg.Height <= 0 {
		return false
	}
	return int64(cfg.Width)*int64(cfg.Height) <= importMaxPixels
}

// beginImport reserves an upload slot for sub; in-flight uploads count
// toward the active cap. The job list is read under the lock so a finished
// upload is always seen either as a job or as in flight.
func (a *App) beginImport(sub string) (ok bool, err error) {
	a.importMu.Lock()
	defer a.importMu.Unlock()
	jobs, err := a.RecipeImports.List()
	if err != nil {
		return false, err
	}
	active := a.importInFlight[sub]
	for _, j := range jobs {
		if j.Meta.UserSub == sub && (j.State == "queued" || j.State == "reading" || j.State == "creating") {
			active++
		}
	}
	if active >= importMaxActive {
		return false, nil
	}
	if a.importInFlight == nil {
		a.importInFlight = map[string]int{}
	}
	a.importInFlight[sub]++
	return true, nil
}

func (a *App) endImport(sub string) {
	a.importMu.Lock()
	defer a.importMu.Unlock()
	if a.importInFlight[sub]--; a.importInFlight[sub] <= 0 {
		delete(a.importInFlight, sub)
	}
}

// handleRecipeImportStatus tells the UI whether to offer the Import tab.
func (a *App) handleRecipeImportStatus(w http.ResponseWriter, r *http.Request, _ *session.UserInfo) {
	httpx.WriteJSON(w, http.StatusOK, map[string]bool{"enabled": a.RecipeImports != nil})
}

func (a *App) handleRecipeImportUpload(w http.ResponseWriter, r *http.Request, user *session.UserInfo) {
	ok, err := a.beginImport(user.Sub)
	if err != nil {
		log.Printf("recipe import: list failed: %v", err)
		httpx.Detail(w, http.StatusInternalServerError, "Could not queue import")
		return
	}
	if !ok {
		httpx.Detail(w, http.StatusTooManyRequests, "Too many imports in progress")
		return
	}
	defer a.endImport(user.Sub)
	free := a.FreeBytes
	if free == nil {
		free = statfsFree
	}
	n, err := free(a.RecipeImports.Root)
	if err != nil {
		log.Printf("recipe import: storage check failed: %v", err)
		httpx.Detail(w, http.StatusInternalServerError, "Storage check failed")
		return
	}
	if n < importMinFree {
		httpx.Detail(w, http.StatusInsufficientStorage, "Not enough storage")
		return
	}
	images, book, status, msg := readImportForm(r)
	if status != 0 {
		httpx.Detail(w, status, msg)
		return
	}
	if len(images) == 0 {
		httpx.Detail(w, http.StatusBadRequest, "At least one image is required")
		return
	}
	for _, img := range images {
		if !validImportJPEG(img) {
			httpx.Detail(w, http.StatusBadRequest, "Images must be JPEG, at most 40 megapixels")
			return
		}
	}
	meta := recipeimport.JobMeta{UserSub: user.Sub, Book: book}
	if a.ImportCatalog != nil {
		ctx, cancel := context.WithTimeout(r.Context(), importCatalogTimeout)
		meta.Catalog, err = a.ImportCatalog(ctx)
		cancel()
		if err != nil {
			log.Printf("recipe import: Mealie catalog unavailable, importing without it: %v", err)
		}
	}
	id, err := a.RecipeImports.Enqueue(meta, images)
	if err != nil {
		log.Printf("recipe import: enqueue failed: %v", err)
		httpx.Detail(w, http.StatusInternalServerError, "Could not queue import")
		return
	}
	httpx.WriteJSON(w, http.StatusAccepted, map[string]string{"id": id})
}

type recipeImportRow struct {
	ID         string   `json:"id"`
	State      string   `json:"state"`
	Book       string   `json:"book"`
	Error      string   `json:"error"`
	CreatedAt  string   `json:"created_at"`
	RecipeURLs []string `json:"recipe_urls"`
	Titles     []string `json:"titles"`
}

func (a *App) handleRecipeImportList(w http.ResponseWriter, r *http.Request, user *session.UserInfo) {
	jobs, err := a.RecipeImports.List()
	if err != nil {
		log.Printf("recipe import: list failed: %v", err)
		httpx.Detail(w, http.StatusInternalServerError, "Could not list imports")
		return
	}
	rows := []recipeImportRow{}
	for _, j := range jobs {
		if j.Meta.UserSub != user.Sub {
			continue
		}
		urls := []string{}
		for _, slug := range j.Slugs {
			urls = append(urls, mealie.RecipeURL(a.MealiePublicURL, slug))
		}
		titles := j.Titles
		if titles == nil {
			titles = []string{}
		}
		rows = append(rows, recipeImportRow{
			ID: j.ID, State: j.State, Book: j.Meta.Book, Error: j.Error,
			CreatedAt: j.CreatedAt.UTC().Format("2006-01-02T15:04:05Z"), RecipeURLs: urls,
			Titles: titles,
		})
	}
	httpx.WriteJSON(w, http.StatusOK, rows)
}

func (a *App) handleRecipeImportRetry(w http.ResponseWriter, r *http.Request, user *session.UserInfo) {
	id := r.PathValue("id")
	jobs, err := a.RecipeImports.List()
	if err != nil {
		httpx.Detail(w, http.StatusInternalServerError, "Could not read imports")
		return
	}
	owned := false
	for _, j := range jobs {
		if j.ID == id && j.Meta.UserSub == user.Sub {
			owned = true
			break
		}
	}
	if !owned {
		httpx.Detail(w, http.StatusNotFound, "Not Found")
		return
	}
	switch err := a.RecipeImports.Requeue(id); {
	case err == nil:
		w.WriteHeader(http.StatusNoContent)
	case errors.Is(err, recipeimport.ErrNotFound), errors.Is(err, recipeimport.ErrInvalidID):
		httpx.Detail(w, http.StatusNotFound, "Not Found")
	case errors.Is(err, recipeimport.ErrNotFailed):
		httpx.Detail(w, http.StatusConflict, "Only failed imports can be retried")
	default:
		log.Printf("recipe import: retry %s failed: %v", id, err)
		httpx.Detail(w, http.StatusInternalServerError, "Could not retry import")
	}
}
