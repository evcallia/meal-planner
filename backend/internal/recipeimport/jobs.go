package recipeimport

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

var (
	ErrInvalidID = errors.New("recipeimport: invalid job id")
	ErrNotFound  = errors.New("recipeimport: job not found")
	ErrNotFailed = errors.New("recipeimport: job is not failed")
)

const (
	dirTmp     = "tmp"
	dirQueue   = "queue"
	dirWork    = "work"
	dirDone    = "done"
	dirArchive = "archive"

	maxTextSize  = 64 << 10
	maxJSONSize  = 8 << 20
	maxImageSize = 32 << 20
	maxMsgSize   = 4 << 10
)

var (
	allDirs   = []string{dirTmp, dirQueue, dirWork, dirDone, dirArchive}
	idPattern = regexp.MustCompile(`^[0-9]{8}T[0-9]{6}Z-[0-9a-f]{8}(-[0-9]+)*$`)
)

// Store is the meal-planner side of the job-directory contract. Job dirs are
// also written by the host runner, so all access goes through an os.Root on
// Root (no path escapes) and only regular files are read or replaced.
// The runner appends "-<n>" to an id when done/<id> already exists; that
// suffix is accepted everywhere.
type Store struct{ Root string }

// JobMeta is what the uploader supplies; Catalog goes into the request only.
type JobMeta struct {
	UserSub, Book string
	Catalog       Catalog
}

type Job struct {
	ID        string
	State     string // queued|reading|creating|failed|done
	Meta      JobMeta
	Error     string
	Slugs     []string
	Titles    []string
	CreatedAt time.Time
}

type jobFile struct {
	ID         string `json:"id"`
	CreatedAt  string `json:"created_at"`
	UserSub    string `json:"user_sub"`
	Book       string `json:"book"`
	ImageCount int    `json:"image_count"`
}

func newID() (string, error) {
	var b [4]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", err
	}
	return time.Now().UTC().Format("20060102T150405Z") + "-" + hex.EncodeToString(b[:]), nil
}

func (s Store) open() (*os.Root, error) { return os.OpenRoot(s.Root) }

func rel(parts ...string) string { return path.Join(parts...) }

// readRegular reads a regular file; the check is made on the opened handle.
func readRegular(r *os.Root, name string, max int64) ([]byte, error) {
	if fi, err := r.Lstat(name); err != nil {
		return nil, err
	} else if !fi.Mode().IsRegular() {
		return nil, fmt.Errorf("recipeimport: %s is not a regular file", path.Base(name))
	}
	f, err := r.Open(name)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil {
		return nil, err
	}
	if !fi.Mode().IsRegular() {
		return nil, fmt.Errorf("recipeimport: %s is not a regular file", path.Base(name))
	}
	if fi.Size() > max {
		return nil, fmt.Errorf("recipeimport: %s too large", path.Base(name))
	}
	b := make([]byte, 0, fi.Size())
	buf := make([]byte, 32<<10)
	for int64(len(b)) <= max {
		n, err := f.Read(buf)
		b = append(b, buf[:n]...)
		if err != nil {
			break
		}
	}
	if int64(len(b)) > max {
		return nil, fmt.Errorf("recipeimport: %s too large", path.Base(name))
	}
	return b, nil
}

// writeFile replaces any existing entry (including a symlink) with a new file.
func writeFile(r *os.Root, name string, data []byte) error {
	if err := r.Remove(name); err != nil && !os.IsNotExist(err) {
		return err
	}
	f, err := r.OpenFile(name, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o640)
	if err != nil {
		return err
	}
	if _, err := f.Write(data); err != nil {
		f.Close()
		return err
	}
	return f.Close()
}

func truncMsg(msg string) []byte {
	if len(msg) > maxMsgSize {
		msg = msg[:maxMsgSize]
	}
	return []byte(msg)
}

func readText(r *os.Root, dir, name string) (string, bool) {
	b, err := readRegular(r, rel(dir, name), maxTextSize)
	if err != nil {
		return "", false
	}
	return strings.TrimSpace(string(b)), true
}

// isFile reports whether name is a regular file, whatever its size.
func isFile(r *os.Root, name string) bool {
	fi, err := r.Lstat(name)
	return err == nil && fi.Mode().IsRegular()
}

func isRealDir(r *os.Root, name string) bool {
	fi, err := r.Lstat(name)
	return err == nil && fi.IsDir()
}

// Init creates Root and every stage directory and clears stale tmp/ entries;
// call it before any Enqueue. Safe to repeat.
func (s Store) Init() error {
	r, err := s.openCreated()
	if err != nil {
		return err
	}
	defer r.Close()
	f, err := r.Open(dirTmp)
	if err != nil {
		return err
	}
	names, err := f.Readdirnames(-1)
	f.Close()
	if err != nil {
		return err
	}
	var errs []error
	for _, n := range names {
		if err := r.RemoveAll(rel(dirTmp, n)); err != nil {
			errs = append(errs, err)
		}
	}
	return errors.Join(errs...)
}

func (s Store) openCreated() (*os.Root, error) {
	if err := os.MkdirAll(s.Root, 0o750); err != nil {
		return nil, err
	}
	r, err := s.open()
	if err != nil {
		return nil, err
	}
	for _, d := range allDirs {
		if err := r.MkdirAll(d, 0o750); err != nil {
			r.Close()
			return nil, err
		}
	}
	return r, nil
}

// Enqueue assembles the job under tmp/ and renames it into queue/; the rename
// is the moment the runner can see it.
func (s Store) Enqueue(meta JobMeta, images [][]byte) (string, error) {
	req, err := BuildRequest(images, meta.Catalog)
	if err != nil {
		return "", err
	}
	if err := os.MkdirAll(s.Root, 0o750); err != nil {
		return "", err
	}
	r, err := s.open()
	if err != nil {
		return "", err
	}
	defer r.Close()
	for _, d := range allDirs {
		if err := r.MkdirAll(d, 0o750); err != nil {
			return "", err
		}
	}
	id, err := newID()
	if err != nil {
		return "", err
	}
	tmp := rel(dirTmp, id)
	if err := r.Mkdir(tmp, 0o750); err != nil {
		return "", err
	}
	fail := func(err error) (string, error) {
		r.RemoveAll(tmp)
		return "", err
	}
	jf, err := json.Marshal(jobFile{
		ID:         id,
		CreatedAt:  time.Now().UTC().Format(time.RFC3339),
		UserSub:    meta.UserSub,
		Book:       meta.Book,
		ImageCount: len(images),
	})
	if err != nil {
		return fail(err)
	}
	files := map[string][]byte{"request.jsonl": req, "schema.json": Schema(meta.Catalog.Labels), "job.json": jf}
	for i, img := range images {
		files[strconv.Itoa(i+1)+".jpg"] = img
	}
	for name, data := range files {
		if err := writeFile(r, rel(tmp, name), data); err != nil {
			return fail(err)
		}
	}
	if err := r.Rename(tmp, rel(dirQueue, id)); err != nil {
		return fail(err)
	}
	return id, nil
}

func load(r *os.Root, state, id string) Job {
	dir := rel(state, id)
	j := Job{ID: id}
	var jf jobFile
	if b, err := readRegular(r, rel(dir, "job.json"), maxJSONSize); err == nil && json.Unmarshal(b, &jf) == nil {
		j.Meta = JobMeta{UserSub: jf.UserSub, Book: jf.Book}
		if t, err := time.Parse(time.RFC3339, jf.CreatedAt); err == nil {
			j.CreatedAt = t
		}
	}
	if j.CreatedAt.IsZero() {
		if fi, err := r.Lstat(dir); err == nil {
			j.CreatedAt = fi.ModTime().UTC()
		}
	}
	if state == dirDone || state == dirArchive {
		j.Titles = readTitles(r, dir)
	}
	switch state {
	case dirTmp, dirQueue:
		j.State = "queued"
	case dirWork:
		j.State = "reading"
	case dirArchive:
		j.State = "done"
		if b, err := readRegular(r, rel(dir, "mealie.json"), maxJSONSize); err == nil {
			var m struct {
				Slugs []string `json:"slugs"`
			}
			if json.Unmarshal(b, &m) == nil {
				j.Slugs = m.Slugs
			}
		}
	case dirDone:
		j.State = "creating"
		for _, f := range []string{"failed.txt", "error.txt"} {
			if isFile(r, rel(dir, f)) {
				j.Error, _ = readText(r, dir, f)
				j.State = "failed"
				break
			}
		}
	}
	return j
}

func readTitles(r *os.Root, dir string) []string {
	b, err := readRegular(r, rel(dir, "result.json"), maxJSONSize)
	if err != nil {
		return nil
	}
	var res ExtractResult
	if json.Unmarshal(b, &res) != nil {
		return nil
	}
	var titles []string
	for _, rec := range res.Recipes {
		if t := strings.TrimSpace(rec.Name); t != "" {
			titles = append(titles, t)
		}
	}
	return titles
}

// list scans the given states in order; a job seen in a later state replaces
// one seen earlier, so a job that moved mid-scan appears once.
func (s Store) list(states ...string) ([]Job, error) {
	r, err := s.open()
	if os.IsNotExist(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	defer r.Close()
	byID := map[string]Job{}
	for _, state := range states {
		f, err := r.Open(state)
		if os.IsNotExist(err) {
			continue
		}
		if err != nil {
			return nil, err
		}
		names, err := f.Readdirnames(-1)
		f.Close()
		if err != nil {
			return nil, err
		}
		for _, name := range names {
			if !idPattern.MatchString(name) || !isRealDir(r, rel(state, name)) {
				continue
			}
			byID[name] = load(r, state, name)
		}
	}
	jobs := make([]Job, 0, len(byID))
	for _, j := range byID {
		jobs = append(jobs, j)
	}
	sort.Slice(jobs, func(i, j int) bool { return jobs[i].ID > jobs[j].ID })
	return jobs, nil
}

// List returns every job, newest first.
func (s Store) List() ([]Job, error) { return s.list(allDirs...) }

const requeueGrace = time.Minute

// Done returns done/ jobs without failed.txt, including runner-failed ones
// so the caller can mark and notify. A job with neither result.json nor
// error.txt is skipped as mid-Requeue until requeueGrace has passed.
func (s Store) Done() ([]Job, error) {
	all, err := s.list(dirDone)
	if err != nil {
		return nil, err
	}
	r, err := s.open()
	if err != nil {
		return nil, err
	}
	defer r.Close()
	var out []Job
	for _, j := range all {
		dir := rel(dirDone, j.ID)
		if isFile(r, rel(dir, "failed.txt")) {
			continue
		}
		if isFile(r, rel(dir, "result.json")) || isFile(r, rel(dir, "error.txt")) {
			out = append(out, j)
		} else if fi, err := r.Lstat(dir); err == nil && time.Since(fi.ModTime()) > requeueGrace {
			out = append(out, j)
		}
	}
	return out, nil
}

// locate returns the state dir holding id.
func locate(r *os.Root, id string) (string, error) {
	if !idPattern.MatchString(id) {
		return "", ErrInvalidID
	}
	for _, d := range allDirs {
		if isRealDir(r, rel(d, id)) {
			return d, nil
		}
	}
	return "", ErrNotFound
}

// openDone opens the store and checks id is a done/ job.
func (s Store) openDone(id string) (*os.Root, error) {
	if !idPattern.MatchString(id) {
		return nil, ErrInvalidID
	}
	r, err := s.open()
	if os.IsNotExist(err) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	if !isRealDir(r, rel(dirDone, id)) {
		r.Close()
		return nil, ErrNotFound
	}
	return r, nil
}

func (s Store) openLocated(id string) (*os.Root, string, error) {
	if !idPattern.MatchString(id) {
		return nil, "", ErrInvalidID
	}
	r, err := s.open()
	if os.IsNotExist(err) {
		return nil, "", ErrNotFound
	}
	if err != nil {
		return nil, "", err
	}
	state, err := locate(r, id)
	if err != nil {
		r.Close()
		return nil, "", err
	}
	return r, state, nil
}

func (s Store) ReadResult(id string) (ExtractResult, error) {
	var res ExtractResult
	r, state, err := s.openLocated(id)
	if err != nil {
		return res, err
	}
	defer r.Close()
	b, err := readRegular(r, rel(state, id, "result.json"), maxJSONSize)
	if err != nil {
		return res, err
	}
	err = json.Unmarshal(b, &res)
	return res, err
}

// Images returns 1.jpg, 2.jpg, ... up to the first gap.
func (s Store) Images(id string) ([][]byte, error) {
	r, state, err := s.openLocated(id)
	if err != nil {
		return nil, err
	}
	defer r.Close()
	var out [][]byte
	for i := 1; ; i++ {
		b, err := readRegular(r, rel(state, id, strconv.Itoa(i)+".jpg"), maxImageSize)
		if os.IsNotExist(err) {
			break
		}
		if err != nil {
			return nil, err
		}
		out = append(out, b)
	}
	if len(out) == 0 {
		return nil, ErrNotFound
	}
	return out, nil
}

// MarkMealieError records the latest Mealie failure (truncated to 4 KiB) and
// returns how many have been recorded for the job.
func (s Store) MarkMealieError(id, msg string) (int, error) {
	r, err := s.openDone(id)
	if err != nil {
		return 0, err
	}
	defer r.Close()
	dir := rel(dirDone, id)
	tries := 0
	if t, ok := readText(r, dir, "mealie_tries"); ok {
		tries, _ = strconv.Atoi(t)
	}
	tries++
	if err := writeFile(r, rel(dir, "mealie_tries"), []byte(strconv.Itoa(tries))); err != nil {
		return 0, err
	}
	if err := writeFile(r, rel(dir, "mealie_error.txt"), truncMsg(msg)); err != nil {
		return 0, err
	}
	return tries, nil
}

// Fail marks a done/ job failed; the reason (truncated to 4 KiB) is shown to
// the user.
func (s Store) Fail(id, msg string) error {
	r, err := s.openDone(id)
	if err != nil {
		return err
	}
	defer r.Close()
	return writeFile(r, rel(dirDone, id, "failed.txt"), truncMsg(msg))
}

// Archive records the created slugs and moves the job from done/ to archive/.
func (s Store) Archive(id string, slugs []string) error {
	r, err := s.openDone(id)
	if err != nil {
		return err
	}
	defer r.Close()
	if slugs == nil {
		slugs = []string{}
	}
	b, err := json.Marshal(map[string][]string{"slugs": slugs})
	if err != nil {
		return err
	}
	if err := writeFile(r, rel(dirDone, id, "mealie.json"), b); err != nil {
		return err
	}
	if err := r.MkdirAll(dirArchive, 0o750); err != nil {
		return err
	}
	return r.Rename(rel(dirDone, id), rel(dirArchive, id))
}

// Requeue retries a failed done/ job. A Mealie-side failure (result.json and
// mealie_error.txt, no error.txt) stays in done/ with created.json so the
// processor reuses it. A runner failure is emptied of run state in done/ and
// renamed to queue/ with nothing stale left inside.
func (s Store) Requeue(id string) error {
	r, state, err := s.openLocated(id)
	if err != nil {
		return err
	}
	defer r.Close()
	if state != dirDone && !isRealDir(r, rel(dirDone, id)) {
		return ErrNotFailed
	}
	dir := rel(dirDone, id)
	hasFailed := isFile(r, rel(dir, "failed.txt"))
	hasErr := isFile(r, rel(dir, "error.txt"))
	if !hasFailed && !hasErr {
		return ErrNotFailed
	}
	if !hasErr && isFile(r, rel(dir, "result.json")) && isFile(r, rel(dir, "mealie_error.txt")) {
		return removeAll(r, dir, "mealie_tries", "mealie_error.txt", "mealie_retry_at", "notified", "failed.txt")
	}
	msg, _ := readText(r, dir, "failed.txt")
	if !hasFailed {
		msg, _ = readText(r, dir, "error.txt")
		if err := writeFile(r, rel(dir, "failed.txt"), truncMsg(msg)); err != nil {
			return err
		}
	}
	if err := removeAll(r, dir, "error.txt", "mealie_error.txt", "mealie_tries", ".attempts", "result.json", "notified", "created.json", "mealie_retry_at"); err != nil {
		return err
	}
	if err := r.MkdirAll(dirQueue, 0o750); err != nil {
		return err
	}
	if err := removeAll(r, dir, "failed.txt"); err != nil {
		return err
	}
	if err := r.Rename(dir, rel(dirQueue, id)); err != nil {
		// Restore the marker, or the emptied job would sit in done/ unlisted.
		if werr := writeFile(r, rel(dir, "failed.txt"), truncMsg(msg)); werr != nil {
			return errors.Join(err, werr)
		}
		return err
	}
	return nil
}

// removeAll deletes the named files in dir, ignoring ones already gone.
func removeAll(r *os.Root, dir string, names ...string) error {
	for _, f := range names {
		if err := r.Remove(rel(dir, f)); err != nil && !os.IsNotExist(err) {
			return err
		}
	}
	return nil
}

// Prune deletes archive/ jobs and failed done/ jobs (failed.txt) created
// more than olderThan ago.
func (s Store) Prune(olderThan time.Duration) error {
	archived, err := s.list(dirArchive)
	if err != nil {
		return err
	}
	done, err := s.list(dirDone)
	if err != nil {
		return err
	}
	if len(archived) == 0 && len(done) == 0 {
		return nil
	}
	r, err := s.open()
	if err != nil {
		return err
	}
	defer r.Close()
	cutoff := time.Now().Add(-olderThan)
	var errs []error
	prune := func(state string, jobs []Job, keep func(Job) bool) {
		for _, j := range jobs {
			if j.CreatedAt.Before(cutoff) && !keep(j) {
				if err := r.RemoveAll(rel(state, j.ID)); err != nil {
					errs = append(errs, err)
				}
			}
		}
	}
	prune(dirArchive, archived, func(Job) bool { return false })
	// failed.txt's mtime is when the job failed; CreatedAt is the upload time.
	for _, j := range done {
		fi, err := r.Lstat(rel(dirDone, j.ID, "failed.txt"))
		if err != nil || !fi.Mode().IsRegular() || !fi.ModTime().Before(cutoff) {
			continue
		}
		if err := r.RemoveAll(rel(dirDone, j.ID)); err != nil {
			errs = append(errs, err)
		}
	}
	return errors.Join(errs...)
}

// CreatedRecipe is a Mealie recipe made for a job; Duplicate remembers the
// possible-duplicate decision so a retry reapplies it.
type CreatedRecipe struct {
	Slug      string `json:"slug"`
	Duplicate bool   `json:"duplicate"`
}

// RecordCreated stores the Mealie recipes created so far, in recipe order, so
// a retry reuses them instead of creating duplicates.
func (s Store) RecordCreated(id string, created []CreatedRecipe) error {
	r, err := s.openDone(id)
	if err != nil {
		return err
	}
	defer r.Close()
	if created == nil {
		created = []CreatedRecipe{}
	}
	b, err := json.Marshal(map[string][]CreatedRecipe{"recipes": created})
	if err != nil {
		return err
	}
	return writeFile(r, rel(dirDone, id, "created.json"), b)
}

// Created returns the recipes recorded by RecordCreated; none recorded is not
// an error.
func (s Store) Created(id string) ([]CreatedRecipe, error) {
	r, err := s.openDone(id)
	if err != nil {
		return nil, err
	}
	defer r.Close()
	b, err := readRegular(r, rel(dirDone, id, "created.json"), maxJSONSize)
	if os.IsNotExist(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var m struct {
		Recipes []CreatedRecipe `json:"recipes"`
	}
	if err := json.Unmarshal(b, &m); err != nil {
		return nil, err
	}
	return m.Recipes, nil
}

// SetRetryAfter records the earliest time the processor may retry the job.
func (s Store) SetRetryAfter(id string, t time.Time) error {
	r, err := s.openDone(id)
	if err != nil {
		return err
	}
	defer r.Close()
	return writeFile(r, rel(dirDone, id, "mealie_retry_at"), []byte(t.UTC().Format(time.RFC3339)))
}

// RetryAfter returns the time set by SetRetryAfter, or the zero time.
func (s Store) RetryAfter(id string) (time.Time, error) {
	r, err := s.openDone(id)
	if err != nil {
		return time.Time{}, err
	}
	defer r.Close()
	txt, ok := readText(r, rel(dirDone, id), "mealie_retry_at")
	if !ok {
		return time.Time{}, nil
	}
	t, err := time.Parse(time.RFC3339, txt)
	if err != nil {
		return time.Time{}, nil
	}
	return t, nil
}

// Notified reports whether the job's outcome has been announced.
func (s Store) Notified(id string) (bool, error) {
	r, err := s.openDone(id)
	if err != nil {
		return false, err
	}
	defer r.Close()
	_, err = r.Lstat(rel(dirDone, id, "notified"))
	if os.IsNotExist(err) {
		return false, nil
	}
	return err == nil, err
}

// MarkNotified drops the "notified" marker in the job dir.
func (s Store) MarkNotified(id string) error {
	r, err := s.openDone(id)
	if err != nil {
		return err
	}
	defer r.Close()
	return writeFile(r, rel(dirDone, id, "notified"), []byte("1"))
}
