package recipeimport

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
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
)

var (
	allDirs   = []string{dirTmp, dirQueue, dirWork, dirDone, dirArchive}
	idPattern = regexp.MustCompile(`^[0-9]{8}T[0-9]{6}Z-[0-9a-f]{8}$`)
)

// Store is the meal-planner side of the job-directory contract. Job dirs are
// also written by the host runner, so every read treats them as untrusted:
// symlinks are skipped and only regular files are read.
type Store struct{ Root string }

type JobMeta struct{ UserSub, Book string }

type Job struct {
	ID        string
	State     string // queued|reading|creating|failed|done
	Meta      JobMeta
	Error     string
	Slugs     []string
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

func (s Store) path(parts ...string) string {
	return filepath.Join(append([]string{s.Root}, parts...)...)
}

// readRegular reads a file only if it is a regular file (not a symlink).
func readRegular(path string, max int64) ([]byte, error) {
	fi, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	if !fi.Mode().IsRegular() {
		return nil, fmt.Errorf("recipeimport: %s is not a regular file", filepath.Base(path))
	}
	if fi.Size() > max {
		return nil, fmt.Errorf("recipeimport: %s too large", filepath.Base(path))
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	return io.ReadAll(io.LimitReader(f, max))
}

// writeFile replaces any existing entry (including a symlink) with a new file.
func writeFile(path string, data []byte) error {
	if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
		return err
	}
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o640)
	if err != nil {
		return err
	}
	if _, err := f.Write(data); err != nil {
		f.Close()
		return err
	}
	return f.Close()
}

func readText(dir, name string) (string, bool) {
	b, err := readRegular(filepath.Join(dir, name), maxTextSize)
	if err != nil {
		return "", false
	}
	return strings.TrimSpace(string(b)), true
}

func isRealDir(path string) bool {
	fi, err := os.Lstat(path)
	return err == nil && fi.IsDir()
}

// Enqueue assembles the job under tmp/ and renames it into queue/; the rename
// is the moment the runner can see it.
func (s Store) Enqueue(meta JobMeta, images [][]byte) (string, error) {
	req, err := BuildRequest(images)
	if err != nil {
		return "", err
	}
	for _, d := range allDirs {
		if err := os.MkdirAll(s.path(d), 0o750); err != nil {
			return "", err
		}
	}
	id, err := newID()
	if err != nil {
		return "", err
	}
	tmp := s.path(dirTmp, id)
	if err := os.Mkdir(tmp, 0o750); err != nil {
		return "", err
	}
	fail := func(err error) (string, error) {
		os.RemoveAll(tmp)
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
	files := map[string][]byte{"request.jsonl": req, "schema.json": Schema(), "job.json": jf}
	for i, img := range images {
		files[strconv.Itoa(i+1)+".jpg"] = img
	}
	for name, data := range files {
		if err := writeFile(filepath.Join(tmp, name), data); err != nil {
			return fail(err)
		}
	}
	if err := os.Rename(tmp, s.path(dirQueue, id)); err != nil {
		return fail(err)
	}
	return id, nil
}

func (s Store) load(state, id string) Job {
	dir := s.path(state, id)
	j := Job{ID: id}
	var jf jobFile
	if b, err := readRegular(filepath.Join(dir, "job.json"), maxJSONSize); err == nil && json.Unmarshal(b, &jf) == nil {
		j.Meta = JobMeta{UserSub: jf.UserSub, Book: jf.Book}
		if t, err := time.Parse(time.RFC3339, jf.CreatedAt); err == nil {
			j.CreatedAt = t
		}
	}
	if j.CreatedAt.IsZero() {
		if fi, err := os.Lstat(dir); err == nil {
			j.CreatedAt = fi.ModTime().UTC()
		}
	}
	switch state {
	case dirTmp, dirQueue:
		j.State = "queued"
	case dirWork:
		j.State = "reading"
	case dirArchive:
		j.State = "done"
		if b, err := readRegular(filepath.Join(dir, "mealie.json"), maxJSONSize); err == nil {
			var m struct {
				Slugs []string `json:"slugs"`
			}
			if json.Unmarshal(b, &m) == nil {
				j.Slugs = m.Slugs
			}
		}
	case dirDone:
		j.State = "creating"
		if msg, ok := readText(dir, "failed.txt"); ok {
			j.State, j.Error = "failed", msg
		} else if msg, ok := readText(dir, "error.txt"); ok {
			j.State, j.Error = "failed", msg
		}
	}
	return j
}

func (s Store) list(states ...string) ([]Job, error) {
	var jobs []Job
	for _, state := range states {
		entries, err := os.ReadDir(s.path(state))
		if os.IsNotExist(err) {
			continue
		}
		if err != nil {
			return nil, err
		}
		for _, e := range entries {
			if !idPattern.MatchString(e.Name()) || !isRealDir(s.path(state, e.Name())) {
				continue
			}
			jobs = append(jobs, s.load(state, e.Name()))
		}
	}
	sort.Slice(jobs, func(i, j int) bool { return jobs[i].ID > jobs[j].ID })
	return jobs, nil
}

// List returns every job, newest first.
func (s Store) List() ([]Job, error) { return s.list(allDirs...) }

// Done returns done/ jobs without failed.txt, including runner-failed ones
// (error.txt) so the caller can mark and notify.
func (s Store) Done() ([]Job, error) {
	all, err := s.list(dirDone)
	if err != nil {
		return nil, err
	}
	var out []Job
	for _, j := range all {
		if _, ok := readText(s.path(dirDone, j.ID), "failed.txt"); !ok {
			out = append(out, j)
		}
	}
	return out, nil
}

// locate returns the state dir holding id.
func (s Store) locate(id string) (string, error) {
	if !idPattern.MatchString(id) {
		return "", ErrInvalidID
	}
	for _, d := range allDirs {
		if isRealDir(s.path(d, id)) {
			return d, nil
		}
	}
	return "", ErrNotFound
}

// inDone returns the done/<id> path, or ErrNotFound if the job is elsewhere.
func (s Store) inDone(id string) (string, error) {
	if !idPattern.MatchString(id) {
		return "", ErrInvalidID
	}
	p := s.path(dirDone, id)
	if !isRealDir(p) {
		return "", ErrNotFound
	}
	return p, nil
}

func (s Store) ReadResult(id string) (ExtractResult, error) {
	var r ExtractResult
	state, err := s.locate(id)
	if err != nil {
		return r, err
	}
	b, err := readRegular(s.path(state, id, "result.json"), maxJSONSize)
	if err != nil {
		return r, err
	}
	err = json.Unmarshal(b, &r)
	return r, err
}

// Images returns 1.jpg, 2.jpg, ... up to the first gap.
func (s Store) Images(id string) ([][]byte, error) {
	state, err := s.locate(id)
	if err != nil {
		return nil, err
	}
	var out [][]byte
	for i := 1; ; i++ {
		b, err := readRegular(s.path(state, id, strconv.Itoa(i)+".jpg"), maxImageSize)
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

// MarkMealieError records the latest Mealie failure and returns how many have
// been recorded for the job.
func (s Store) MarkMealieError(id, msg string) (int, error) {
	dir, err := s.inDone(id)
	if err != nil {
		return 0, err
	}
	tries := 0
	if t, ok := readText(dir, "mealie_tries"); ok {
		tries, _ = strconv.Atoi(t)
	}
	tries++
	if err := writeFile(filepath.Join(dir, "mealie_tries"), []byte(strconv.Itoa(tries))); err != nil {
		return 0, err
	}
	if err := writeFile(filepath.Join(dir, "mealie_error.txt"), []byte(msg)); err != nil {
		return 0, err
	}
	return tries, nil
}

// Fail marks a done/ job failed; the reason is shown to the user.
func (s Store) Fail(id, msg string) error {
	dir, err := s.inDone(id)
	if err != nil {
		return err
	}
	return writeFile(filepath.Join(dir, "failed.txt"), []byte(msg))
}

// Archive records the created slugs and moves the job from done/ to archive/.
func (s Store) Archive(id string, slugs []string) error {
	dir, err := s.inDone(id)
	if err != nil {
		return err
	}
	if slugs == nil {
		slugs = []string{}
	}
	b, err := json.Marshal(map[string][]string{"slugs": slugs})
	if err != nil {
		return err
	}
	if err := writeFile(filepath.Join(dir, "mealie.json"), b); err != nil {
		return err
	}
	if err := os.MkdirAll(s.path(dirArchive), 0o750); err != nil {
		return err
	}
	return os.Rename(dir, s.path(dirArchive, id))
}

// Requeue moves a failed done/ job back to queue/ with all run state removed.
func (s Store) Requeue(id string) error {
	state, err := s.locate(id)
	if err != nil {
		return err
	}
	if state != dirDone {
		return ErrNotFailed
	}
	dir := s.path(dirDone, id)
	_, hasFailed := readText(dir, "failed.txt")
	_, hasErr := readText(dir, "error.txt")
	if !hasFailed && !hasErr {
		return ErrNotFailed
	}
	for _, f := range []string{"error.txt", "failed.txt", "mealie_error.txt", "mealie_tries", ".attempts", "result.json", "notified"} {
		if err := os.Remove(filepath.Join(dir, f)); err != nil && !os.IsNotExist(err) {
			return err
		}
	}
	return os.Rename(dir, s.path(dirQueue, id))
}

// Prune deletes archive/ jobs created more than olderThan ago.
func (s Store) Prune(olderThan time.Duration) error {
	jobs, err := s.list(dirArchive)
	if err != nil {
		return err
	}
	cutoff := time.Now().Add(-olderThan)
	var errs []error
	for _, j := range jobs {
		if j.CreatedAt.Before(cutoff) {
			if err := os.RemoveAll(s.path(dirArchive, j.ID)); err != nil {
				errs = append(errs, err)
			}
		}
	}
	return errors.Join(errs...)
}
