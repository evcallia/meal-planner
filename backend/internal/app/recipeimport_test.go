package app

import (
	"bytes"
	"context"
	"errors"
	"image"
	"image/jpeg"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"mealplanner/internal/recipeimport"
)

func enableRecipeImport(t *testing.T, ta *testApp) recipeimport.Store {
	t.Helper()
	store := recipeimport.Store{Root: t.TempDir()}
	ta.App.RecipeImports = &store
	ta.App.MealiePublicURL = "https://recipes.example"
	ta.App.FreeBytes = func(string) (uint64, error) { return 100 << 30, nil }
	ta.h = ta.App.Handler()
	return store
}

// toDone moves a queued job to done/, as the runner does when it finishes.
func toDone(t *testing.T, store recipeimport.Store, id string) {
	t.Helper()
	if err := os.Rename(filepath.Join(store.Root, "queue", id), filepath.Join(store.Root, "done", id)); err != nil {
		t.Fatal(err)
	}
}

func jpegBytes(t *testing.T, w, h int) []byte {
	t.Helper()
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, image.NewGray(image.Rect(0, 0, w, h)), nil); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

type filePart struct {
	field string
	data  []byte
}

func (ta *testApp) upload(t *testing.T, book string, parts ...filePart) *result {
	t.Helper()
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	if book != "" {
		_ = mw.WriteField("book", book)
	}
	for i, p := range parts {
		fw, err := mw.CreateFormFile(p.field, "p"+string(rune('a'+i))+".jpg")
		if err != nil {
			t.Fatal(err)
		}
		_, _ = fw.Write(p.data)
	}
	_ = mw.Close()
	req := httptest.NewRequest("POST", "/api/recipe-imports", &body)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	req.AddCookie(ta.Cookie)
	rec := httptest.NewRecorder()
	ta.h.ServeHTTP(rec, req)
	return &result{Status: rec.Code, Body: rec.Body.Bytes(), Header: rec.Header()}
}

func images(t *testing.T, n int) []filePart {
	img := jpegBytes(t, 8, 8)
	out := make([]filePart, n)
	for i := range out {
		out[i] = filePart{"images", img}
	}
	return out
}

func TestUploadCreatesQueuedJob(t *testing.T) {
	ta := newTestApp(t)
	store := enableRecipeImport(t, ta)
	resp := ta.upload(t, "  Salt Fat  ", images(t, 2)...)
	if resp.Status != 202 {
		t.Fatalf("status = %d: %s", resp.Status, resp.Body)
	}
	id, _ := resp.Obj()["id"].(string)
	if id == "" {
		t.Fatalf("no id: %s", resp.Body)
	}
	jobs, err := store.List()
	if err != nil || len(jobs) != 1 {
		t.Fatalf("jobs = %+v err=%v", jobs, err)
	}
	j := jobs[0]
	if j.ID != id || j.State != "queued" || j.Meta.UserSub != TestSub || j.Meta.Book != "Salt Fat" {
		t.Errorf("job = %+v", j)
	}
}

func TestUploadRejectsNoImages(t *testing.T) {
	ta := newTestApp(t)
	enableRecipeImport(t, ta)
	if resp := ta.upload(t, "x"); resp.Status != 400 {
		t.Errorf("status = %d: %s", resp.Status, resp.Body)
	}
}

func TestUploadRejectsNineImages(t *testing.T) {
	ta := newTestApp(t)
	store := enableRecipeImport(t, ta)
	if resp := ta.upload(t, "", images(t, 9)...); resp.Status != 400 {
		t.Errorf("status = %d: %s", resp.Status, resp.Body)
	}
	if jobs, _ := store.List(); len(jobs) != 0 {
		t.Errorf("jobs enqueued: %+v", jobs)
	}
}

func TestUploadAcceptsEightImages(t *testing.T) {
	ta := newTestApp(t)
	enableRecipeImport(t, ta)
	if resp := ta.upload(t, "", images(t, 8)...); resp.Status != 202 {
		t.Errorf("status = %d: %s", resp.Status, resp.Body)
	}
}

func TestUploadRejectsNonJPEG(t *testing.T) {
	ta := newTestApp(t)
	enableRecipeImport(t, ta)
	png := []byte("\x89PNG\r\n\x1a\n" + strings.Repeat("x", 64))
	if resp := ta.upload(t, "", filePart{"images", png}); resp.Status != 400 {
		t.Errorf("png: status = %d: %s", resp.Status, resp.Body)
	}
	// JPEG magic but undecodable.
	fake := append([]byte{0xFF, 0xD8, 0xFF, 0xE0}, []byte(strings.Repeat("x", 64))...)
	if resp := ta.upload(t, "", filePart{"images", fake}); resp.Status != 400 {
		t.Errorf("fake jpeg: status = %d: %s", resp.Status, resp.Body)
	}
}

func TestUploadRejectsHugePixelCount(t *testing.T) {
	ta := newTestApp(t)
	enableRecipeImport(t, ta)
	big := jpegBytes(t, 7000, 6000) // 42 MP
	if resp := ta.upload(t, "", filePart{"images", big}); resp.Status != 400 {
		t.Errorf("status = %d: %s", resp.Status, resp.Body)
	}
}

func TestUploadRejectsOversize(t *testing.T) {
	ta := newTestApp(t)
	enableRecipeImport(t, ta)
	data := append(jpegBytes(t, 8, 8), bytes.Repeat([]byte{0}, 4<<20)...)
	if resp := ta.upload(t, "", filePart{"images", data}); resp.Status != 413 {
		t.Errorf("status = %d: %s", resp.Status, resp.Body)
	}
}

func TestUploadRejectsLongBook(t *testing.T) {
	ta := newTestApp(t)
	enableRecipeImport(t, ta)
	if resp := ta.upload(t, strings.Repeat("a", 101), images(t, 1)...); resp.Status != 400 {
		t.Errorf("status = %d: %s", resp.Status, resp.Body)
	}
}

func TestListOnlyOwnJobs(t *testing.T) {
	ta := newTestApp(t)
	store := enableRecipeImport(t, ta)
	img := [][]byte{jpegBytes(t, 8, 8)}
	mine, _ := store.Enqueue(recipeimport.JobMeta{UserSub: TestSub, Book: "Mine"}, img)
	if _, err := store.Enqueue(recipeimport.JobMeta{UserSub: "someone-else"}, img); err != nil {
		t.Fatal(err)
	}
	resp := ta.GET("/api/recipe-imports")
	if resp.Status != 200 {
		t.Fatalf("status = %d: %s", resp.Status, resp.Body)
	}
	list := resp.List()
	if len(list) != 1 {
		t.Fatalf("list = %s", resp.Body)
	}
	row := list[0].(map[string]any)
	if row["id"] != mine || row["state"] != "queued" || row["book"] != "Mine" {
		t.Errorf("row = %+v", row)
	}
	if urls, ok := row["recipe_urls"].([]any); !ok || len(urls) != 0 {
		t.Errorf("recipe_urls = %+v", row["recipe_urls"])
	}
	if _, ok := row["created_at"].(string); !ok {
		t.Errorf("created_at = %+v", row["created_at"])
	}
}

func TestListEmptyIsArray(t *testing.T) {
	ta := newTestApp(t)
	enableRecipeImport(t, ta)
	if resp := ta.GET("/api/recipe-imports"); strings.TrimSpace(string(resp.Body)) != "[]" {
		t.Errorf("body = %s", resp.Body)
	}
}

func TestListDoneJobHasRecipeURLs(t *testing.T) {
	ta := newTestApp(t)
	store := enableRecipeImport(t, ta)
	id, _ := store.Enqueue(recipeimport.JobMeta{UserSub: TestSub}, [][]byte{jpegBytes(t, 8, 8)})
	toDone(t, store, id)
	if err := store.Archive(id, []string{"pasta"}); err != nil {
		t.Fatal(err)
	}
	row := ta.GET("/api/recipe-imports").List()[0].(map[string]any)
	urls, _ := row["recipe_urls"].([]any)
	if row["state"] != "done" || len(urls) != 1 || urls[0] != "https://recipes.example/g/home/r/pasta" {
		t.Errorf("row = %+v", row)
	}
}

func TestRetryOnlyFailed(t *testing.T) {
	ta := newTestApp(t)
	store := enableRecipeImport(t, ta)
	img := [][]byte{jpegBytes(t, 8, 8)}
	queued, _ := store.Enqueue(recipeimport.JobMeta{UserSub: TestSub}, img)
	if resp := ta.POST("/api/recipe-imports/"+queued+"/retry", nil); resp.Status != 409 {
		t.Errorf("queued retry = %d: %s", resp.Status, resp.Body)
	}
	if resp := ta.POST("/api/recipe-imports/nope/retry", nil); resp.Status != 404 {
		t.Errorf("missing retry = %d", resp.Status)
	}
	failed, _ := store.Enqueue(recipeimport.JobMeta{UserSub: TestSub}, img)
	toDone(t, store, failed)
	if err := store.Fail(failed, "boom"); err != nil {
		t.Fatal(err)
	}
	if resp := ta.POST("/api/recipe-imports/"+failed+"/retry", nil); resp.Status != 204 {
		t.Errorf("failed retry = %d: %s", resp.Status, resp.Body)
	}
}

func TestRetryOtherUsersJobIs404(t *testing.T) {
	ta := newTestApp(t)
	store := enableRecipeImport(t, ta)
	id, _ := store.Enqueue(recipeimport.JobMeta{UserSub: "someone-else"}, [][]byte{jpegBytes(t, 8, 8)})
	toDone(t, store, id)
	if err := store.Fail(id, "boom"); err != nil {
		t.Fatal(err)
	}
	if resp := ta.POST("/api/recipe-imports/"+id+"/retry", nil); resp.Status != 404 {
		t.Errorf("status = %d: %s", resp.Status, resp.Body)
	}
}

func TestRecipeImportRequiresAuth(t *testing.T) {
	ta := newTestApp(t)
	enableRecipeImport(t, ta)
	if resp := ta.Anon("GET", "/api/recipe-imports", nil); resp.Status != 401 {
		t.Errorf("status = %d", resp.Status)
	}
}

func TestRoutesAbsentWhenDisabled(t *testing.T) {
	ta := newTestApp(t)
	for _, c := range [][2]string{{"GET", "/api/recipe-imports"}, {"POST", "/api/recipe-imports"}, {"POST", "/api/recipe-imports/x/retry"}} {
		resp := ta.do(c[0], c[1], nil, ta.Cookie)
		if resp.Status != http.StatusNotFound || !strings.Contains(string(resp.Body), "Not Found") {
			t.Errorf("%v: status = %d body = %s", c, resp.Status, resp.Body)
		}
	}
}

func TestRecipeImportStatus(t *testing.T) {
	ta := newTestApp(t)
	if resp := ta.GET("/api/recipe-imports/status"); resp.Status != 200 || !strings.Contains(string(resp.Body), `"enabled":false`) {
		t.Errorf("disabled: status = %d body = %s", resp.Status, resp.Body)
	}
	enableRecipeImport(t, ta)
	if resp := ta.GET("/api/recipe-imports/status"); resp.Status != 200 || !strings.Contains(string(resp.Body), `"enabled":true`) {
		t.Errorf("enabled: status = %d body = %s", resp.Status, resp.Body)
	}
	if resp := ta.Anon("GET", "/api/recipe-imports/status", nil); resp.Status != 401 {
		t.Errorf("anon: status = %d", resp.Status)
	}
}

func uploadWith(t *testing.T, ta *testApp, hdr map[string]string, cookie *http.Cookie) *result {
	t.Helper()
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	fw, _ := mw.CreateFormFile("images", "a.jpg")
	_, _ = fw.Write(jpegBytes(t, 8, 8))
	_ = mw.Close()
	req := httptest.NewRequest("POST", "/api/recipe-imports", &body)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	if cookie != nil {
		req.AddCookie(cookie)
	}
	rec := httptest.NewRecorder()
	ta.h.ServeHTTP(rec, req)
	return &result{Status: rec.Code, Body: rec.Body.Bytes()}
}

func TestSameOriginCheck(t *testing.T) {
	ta := newTestApp(t)
	enableRecipeImport(t, ta)
	cases := []struct {
		name string
		hdr  map[string]string
		want int
	}{
		{"cross-site origin", map[string]string{"Origin": "https://evil.example"}, 403},
		{"cross-site fetch metadata", map[string]string{"Sec-Fetch-Site": "cross-site"}, 403},
		{"same-site fetch metadata", map[string]string{"Sec-Fetch-Site": "same-site"}, 403},
		{"matching origin", map[string]string{"Origin": "http://example.com"}, 202},
		{"same-origin fetch metadata", map[string]string{"Sec-Fetch-Site": "same-origin"}, 202},
		{"no headers", nil, 202},
	}
	for _, c := range cases {
		if resp := uploadWith(t, ta, c.hdr, ta.Cookie); resp.Status != c.want {
			t.Errorf("%s: status = %d: %s", c.name, resp.Status, resp.Body)
		}
	}
}

func TestRetryRejectsCrossSite(t *testing.T) {
	ta := newTestApp(t)
	enableRecipeImport(t, ta)
	req := httptest.NewRequest("POST", "/api/recipe-imports/abc/retry", nil)
	req.Header.Set("Origin", "https://evil.example")
	req.AddCookie(ta.Cookie)
	rec := httptest.NewRecorder()
	ta.h.ServeHTTP(rec, req)
	if rec.Code != 403 {
		t.Errorf("status = %d", rec.Code)
	}
}

func TestUploadCapsActiveJobs(t *testing.T) {
	ta := newTestApp(t)
	store := enableRecipeImport(t, ta)
	img := [][]byte{jpegBytes(t, 8, 8)}
	for i := 0; i < 5; i++ {
		if _, err := store.Enqueue(recipeimport.JobMeta{UserSub: TestSub}, img); err != nil {
			t.Fatal(err)
		}
	}
	if resp := ta.upload(t, "", images(t, 1)...); resp.Status != 429 {
		t.Errorf("status = %d: %s", resp.Status, resp.Body)
	}
	other := ta.LoginAs("other-user", "o@example.com", "Other")
	if resp := uploadWith(t, ta, nil, other); resp.Status != 202 {
		t.Errorf("other user status = %d: %s", resp.Status, resp.Body)
	}
}

func TestUploadCapCountsInFlightUploads(t *testing.T) {
	ta := newTestApp(t)
	store := enableRecipeImport(t, ta)
	img := [][]byte{jpegBytes(t, 8, 8)}
	for i := 0; i < importMaxActive-1; i++ {
		if _, err := store.Enqueue(recipeimport.JobMeta{UserSub: TestSub}, img); err != nil {
			t.Fatal(err)
		}
	}
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	fw, _ := mw.CreateFormFile("images", "a.jpg")
	_, _ = fw.Write(jpegBytes(t, 8, 8))
	_ = mw.Close()
	pr, pw := io.Pipe()
	req := httptest.NewRequest("POST", "/api/recipe-imports", pr)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	req.AddCookie(ta.Cookie)
	rec := httptest.NewRecorder()
	done := make(chan struct{})
	go func() { ta.h.ServeHTTP(rec, req); close(done) }()
	raw := body.Bytes()
	// The pipe write returns only once the handler is reading the body.
	if _, err := pw.Write(raw[:10]); err != nil {
		t.Fatal(err)
	}
	if resp := ta.upload(t, "", images(t, 1)...); resp.Status != 429 {
		t.Errorf("concurrent upload status = %d: %s", resp.Status, resp.Body)
	}
	pw.Write(raw[10:])
	pw.Close()
	<-done
	if rec.Code != 202 {
		t.Errorf("first upload status = %d: %s", rec.Code, rec.Body)
	}
	if resp := ta.upload(t, "", images(t, 1)...); resp.Status != 429 {
		t.Errorf("after completion status = %d: %s", resp.Status, resp.Body)
	}
}

func TestOversizeImageMessageMatchesLimit(t *testing.T) {
	ta := newTestApp(t)
	enableRecipeImport(t, ta)
	resp := ta.upload(t, "", filePart{"images", make([]byte, importMaxImage+1)})
	if resp.Status != 413 || !strings.Contains(string(resp.Body), "3.5 MB") {
		t.Errorf("status = %d: %s", resp.Status, resp.Body)
	}
}

func TestUploadRejectsLowDisk(t *testing.T) {
	ta := newTestApp(t)
	store := enableRecipeImport(t, ta)
	ta.App.FreeBytes = func(string) (uint64, error) { return 1 << 20, nil }
	if resp := ta.upload(t, "", images(t, 1)...); resp.Status != 507 {
		t.Errorf("status = %d: %s", resp.Status, resp.Body)
	}
	if jobs, _ := store.List(); len(jobs) != 0 {
		t.Errorf("jobs enqueued: %+v", jobs)
	}
	ta.App.FreeBytes = func(string) (uint64, error) { return 2 << 30, nil }
	if resp := ta.upload(t, "", images(t, 1)...); resp.Status != 202 {
		t.Errorf("status = %d: %s", resp.Status, resp.Body)
	}
}

func TestUnauthenticatedUploadEnqueuesNothing(t *testing.T) {
	ta := newTestApp(t)
	store := enableRecipeImport(t, ta)
	if resp := uploadWith(t, ta, nil, nil); resp.Status != 401 {
		t.Errorf("status = %d: %s", resp.Status, resp.Body)
	}
	if jobs, _ := store.List(); len(jobs) != 0 {
		t.Errorf("jobs enqueued: %+v", jobs)
	}
}

func TestSameOriginDevProxyShape(t *testing.T) {
	ta := newTestApp(t)
	enableRecipeImport(t, ta)
	hdr := map[string]string{"Sec-Fetch-Site": "same-origin", "Origin": "http://localhost:5173"}
	if resp := uploadWith(t, ta, hdr, ta.Cookie); resp.Status != 202 {
		t.Errorf("status = %d: %s", resp.Status, resp.Body)
	}
}

func TestUploadStorageCheckError(t *testing.T) {
	ta := newTestApp(t)
	store := enableRecipeImport(t, ta)
	ta.App.FreeBytes = func(string) (uint64, error) { return 0, errors.New("statfs failed") }
	if resp := ta.upload(t, "", images(t, 1)...); resp.Status != 500 || !strings.Contains(string(resp.Body), "Storage check failed") {
		t.Errorf("status = %d: %s", resp.Status, resp.Body)
	}
	if jobs, _ := store.List(); len(jobs) != 0 {
		t.Errorf("jobs enqueued: %+v", jobs)
	}
}

func TestUnauthenticatedCrossSiteIs401(t *testing.T) {
	ta := newTestApp(t)
	enableRecipeImport(t, ta)
	hdr := map[string]string{"Origin": "https://evil.example", "Sec-Fetch-Site": "cross-site"}
	if resp := uploadWith(t, ta, hdr, nil); resp.Status != 401 {
		t.Errorf("status = %d: %s", resp.Status, resp.Body)
	}
}

func queuedFile(t *testing.T, store recipeimport.Store, name string) string {
	jobs, err := store.List()
	if err != nil || len(jobs) != 1 {
		t.Fatalf("jobs = %+v err=%v", jobs, err)
	}
	b, err := os.ReadFile(filepath.Join(store.Root, "queue", jobs[0].ID, name))
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func TestUploadSendsMealieCatalog(t *testing.T) {
	ta := newTestApp(t)
	store := enableRecipeImport(t, ta)
	ta.App.ImportCatalog = func(context.Context) (recipeimport.Catalog, error) {
		return recipeimport.Catalog{Foods: []string{"Green Onion"}, Labels: []string{"Produce"}}, nil
	}
	if resp := ta.upload(t, "", images(t, 1)...); resp.Status != 202 {
		t.Fatalf("status = %d: %s", resp.Status, resp.Body)
	}
	if req := queuedFile(t, store, "request.jsonl"); !strings.Contains(req, `food_list\":[\"Green Onion`) {
		t.Fatalf("request lacks catalog: %.200s", req)
	}
	if schema := queuedFile(t, store, "schema.json"); !strings.Contains(schema, `"Produce"`) {
		t.Fatal("schema lacks labels")
	}
}

func TestUploadWithoutCatalogStillQueues(t *testing.T) {
	ta := newTestApp(t)
	store := enableRecipeImport(t, ta)
	ta.App.ImportCatalog = func(context.Context) (recipeimport.Catalog, error) {
		return recipeimport.Catalog{}, errors.New("mealie asleep")
	}
	if resp := ta.upload(t, "", images(t, 1)...); resp.Status != 202 {
		t.Fatalf("status = %d: %s", resp.Status, resp.Body)
	}
	if req := queuedFile(t, store, "request.jsonl"); strings.Contains(req, "Reference data") {
		t.Fatal("unexpected catalog")
	}
}
