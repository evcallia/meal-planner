package recipeimport

import (
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

func newStore(t *testing.T) Store { return Store{Root: t.TempDir()} }

func enqueue(t *testing.T, s Store) string {
	t.Helper()
	id, err := s.Enqueue(JobMeta{UserSub: "u1", Book: "Joy"}, [][]byte{[]byte("a"), []byte("b")})
	if err != nil {
		t.Fatal(err)
	}
	return id
}

func move(t *testing.T, s Store, id, from, to string) {
	t.Helper()
	if err := os.Rename(filepath.Join(s.Root, from, id), filepath.Join(s.Root, to, id)); err != nil {
		t.Fatal(err)
	}
}

func write(t *testing.T, s Store, dir, id, name, content string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(s.Root, dir, id, name), []byte(content), 0o640); err != nil {
		t.Fatal(err)
	}
}

func exists(s Store, dir, id, name string) bool {
	_, err := os.Lstat(filepath.Join(s.Root, dir, id, name))
	return err == nil
}

func TestEnqueueIsAtomic(t *testing.T) {
	s := newStore(t)
	id := enqueue(t, s)
	if !idPattern.MatchString(id) {
		t.Fatalf("bad id %q", id)
	}
	entries, err := os.ReadDir(filepath.Join(s.Root, "tmp"))
	if err != nil || len(entries) != 0 {
		t.Fatalf("tmp not empty: %v %v", entries, err)
	}
	for _, f := range []string{"request.jsonl", "schema.json", "job.json", "1.jpg", "2.jpg"} {
		if !exists(s, "queue", id, f) {
			t.Errorf("missing %s", f)
		}
	}
	for _, d := range []string{"work", "done", "archive"} {
		if _, err := os.Stat(filepath.Join(s.Root, d)); err != nil {
			t.Errorf("missing dir %s", d)
		}
	}
}

func TestEnqueueRejectsNoImages(t *testing.T) {
	if _, err := newStore(t).Enqueue(JobMeta{}, nil); err == nil {
		t.Fatal("want error")
	}
}

func TestIDsSortInArrivalOrder(t *testing.T) {
	s := newStore(t)
	a := enqueue(t, s)
	time.Sleep(1100 * time.Millisecond)
	b := enqueue(t, s)
	if !(a < b) {
		t.Fatalf("%s !< %s", a, b)
	}
	jobs, err := s.List()
	if err != nil || len(jobs) != 2 || jobs[0].ID != b {
		t.Fatalf("want newest first: %+v %v", jobs, err)
	}
}

func TestListStates(t *testing.T) {
	s := newStore(t)
	mk := func(dir string) string {
		id := enqueue(t, s)
		time.Sleep(2 * time.Millisecond)
		move(t, s, id, "queue", dir)
		return id
	}
	queued := enqueue(t, s)
	reading := mk("work")
	creating := mk("done")
	errTxt := mk("done")
	write(t, s, "done", errTxt, "error.txt", " claude not logged in\n")
	failedTxt := mk("done")
	write(t, s, "done", failedTxt, "error.txt", "ignored")
	write(t, s, "done", failedTxt, "failed.txt", "gave up\n")
	archived := mk("archive")
	write(t, s, "archive", archived, "mealie.json", `{"slugs":["a","b"]}`)

	// A tmp job reads as queued.
	tmpID := "20200101T000000Z-deadbeef"
	if err := os.MkdirAll(filepath.Join(s.Root, "tmp", tmpID), 0o750); err != nil {
		t.Fatal(err)
	}

	jobs, err := s.List()
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]Job{}
	for _, j := range jobs {
		got[j.ID] = j
	}
	check := func(id, state, errText string) {
		t.Helper()
		j, ok := got[id]
		if !ok || j.State != state || j.Error != errText {
			t.Errorf("%s: got %+v want state=%s error=%q", id, j, state, errText)
		}
	}
	check(queued, "queued", "")
	check(tmpID, "queued", "")
	check(reading, "reading", "")
	check(creating, "creating", "")
	check(errTxt, "failed", "claude not logged in")
	check(failedTxt, "failed", "gave up")
	check(archived, "done", "")
	if !reflect.DeepEqual(got[archived].Slugs, []string{"a", "b"}) {
		t.Errorf("slugs: %v", got[archived].Slugs)
	}
	if m := got[queued].Meta; m.UserSub != "u1" || m.Book != "Joy" {
		t.Errorf("meta: %+v", m)
	}
	if got[queued].CreatedAt.IsZero() {
		t.Error("CreatedAt not set")
	}
}

func TestDoneExcludesFailedTxt(t *testing.T) {
	s := newStore(t)
	a, b, c, d := enqueue(t, s), enqueue(t, s), enqueue(t, s), enqueue(t, s)
	for _, id := range []string{a, b, c, d} {
		move(t, s, id, "queue", "done")
	}
	write(t, s, "done", a, "result.json", "{}")
	write(t, s, "done", b, "error.txt", "boom")
	write(t, s, "done", c, "failed.txt", "boom")
	// d has neither result.json nor error.txt: mid-Requeue, so skipped.
	jobs, err := s.Done()
	if err != nil {
		t.Fatal(err)
	}
	ids := map[string]bool{}
	for _, j := range jobs {
		ids[j.ID] = true
	}
	if len(jobs) != 2 || !ids[a] || !ids[b] {
		t.Fatalf("got %+v", jobs)
	}
}

func TestRequeueClearsErrorsAndAttempts(t *testing.T) {
	s := newStore(t)
	id := enqueue(t, s)
	move(t, s, id, "queue", "done")
	junk := []string{"error.txt", "failed.txt", "mealie_error.txt", "mealie_tries", ".attempts", "result.json", "notified"}
	for _, f := range junk {
		write(t, s, "done", id, f, "x")
	}
	if err := s.Requeue(id); err != nil {
		t.Fatal(err)
	}
	for _, f := range junk {
		if exists(s, "queue", id, f) {
			t.Errorf("%s survived", f)
		}
	}
	for _, f := range []string{"request.jsonl", "job.json", "1.jpg"} {
		if !exists(s, "queue", id, f) {
			t.Errorf("%s lost", f)
		}
	}
	if exists(s, "done", id, "job.json") {
		t.Error("still in done")
	}
}

func TestRequeueMealieFailureStaysInDone(t *testing.T) {
	s := newStore(t)
	id := enqueue(t, s)
	move(t, s, id, "queue", "done")
	for f, c := range map[string]string{"result.json": "{}", "created.json": `{"recipes":[]}`, "failed.txt": "x",
		"mealie_error.txt": "x", "mealie_tries": "5", "mealie_retry_at": "x", "notified": "x"} {
		write(t, s, "done", id, f, c)
	}
	if err := s.Requeue(id); err != nil {
		t.Fatal(err)
	}
	if exists(s, "queue", id, "job.json") || !exists(s, "done", id, "job.json") {
		t.Fatal("job left done/")
	}
	for _, f := range []string{"result.json", "created.json", "request.jsonl"} {
		if !exists(s, "done", id, f) {
			t.Errorf("%s lost", f)
		}
	}
	for _, f := range []string{"failed.txt", "mealie_error.txt", "mealie_tries", "mealie_retry_at", "notified"} {
		if exists(s, "done", id, f) {
			t.Errorf("%s survived", f)
		}
	}
}

func TestRequeueRunnerFailureFullReset(t *testing.T) {
	s := newStore(t)
	id := enqueue(t, s)
	move(t, s, id, "queue", "done")
	write(t, s, "done", id, "error.txt", "boom")
	write(t, s, "done", id, "result.json", "{}")
	write(t, s, "done", id, "created.json", "{}")
	if err := s.Requeue(id); err != nil {
		t.Fatal(err)
	}
	if !exists(s, "queue", id, "job.json") || exists(s, "queue", id, "result.json") || exists(s, "queue", id, "created.json") || exists(s, "queue", id, "failed.txt") {
		t.Fatal("expected full requeue")
	}
	if entries, _ := os.ReadDir(filepath.Join(s.Root, "tmp")); len(entries) != 0 {
		t.Fatalf("job passed through tmp/: %v", entries)
	}
}

func TestRequeueErrors(t *testing.T) {
	s := newStore(t)
	id := enqueue(t, s)
	move(t, s, id, "queue", "done")
	if err := s.Requeue(id); err != ErrNotFailed {
		t.Fatalf("done without error: %v", err)
	}
	q := enqueue(t, s)
	if err := s.Requeue(q); err != ErrNotFailed {
		t.Fatalf("queued: %v", err)
	}
	if err := s.Requeue("20200101T000000Z-00000000"); err != ErrNotFound {
		t.Fatalf("missing: %v", err)
	}
}

func TestMarkMealieErrorCountsTries(t *testing.T) {
	s := newStore(t)
	id := enqueue(t, s)
	move(t, s, id, "queue", "done")
	for want := 1; want <= 3; want++ {
		n, err := s.MarkMealieError(id, "msg"+string(rune('0'+want)))
		if err != nil || n != want {
			t.Fatalf("want %d got %d %v", want, n, err)
		}
	}
	b, _ := os.ReadFile(filepath.Join(s.Root, "done", id, "mealie_error.txt"))
	if string(b) != "msg3" {
		t.Fatalf("mealie_error.txt = %q", b)
	}
}

func TestFailAndArchive(t *testing.T) {
	s := newStore(t)
	id := enqueue(t, s)
	move(t, s, id, "queue", "done")
	if err := s.Fail(id, "nope"); err != nil {
		t.Fatal(err)
	}
	if !exists(s, "done", id, "failed.txt") {
		t.Fatal("no failed.txt")
	}
	id2 := enqueue(t, s)
	move(t, s, id2, "queue", "done")
	if err := s.Archive(id2, []string{"x"}); err != nil {
		t.Fatal(err)
	}
	if !exists(s, "archive", id2, "mealie.json") || exists(s, "done", id2, "job.json") {
		t.Fatal("archive wrong")
	}
}

func TestReadResultAndImages(t *testing.T) {
	s := newStore(t)
	id := enqueue(t, s)
	move(t, s, id, "queue", "done")
	write(t, s, "done", id, "result.json", `{"contains_recipe":true,"recipes":[{"name":"Soup"}]}`)
	r, err := s.ReadResult(id)
	if err != nil || !r.ContainsRecipe || r.Recipes[0].Name != "Soup" {
		t.Fatalf("%+v %v", r, err)
	}
	imgs, err := s.Images(id)
	if err != nil || len(imgs) != 2 || string(imgs[0]) != "a" || string(imgs[1]) != "b" {
		t.Fatalf("%q %v", imgs, err)
	}
}

func TestPruneRemovesOnlyOldArchive(t *testing.T) {
	s := newStore(t)
	oldID, newID, doneID := enqueue(t, s), enqueue(t, s), enqueue(t, s)
	for _, id := range []string{oldID, newID} {
		move(t, s, id, "queue", "archive")
	}
	move(t, s, doneID, "queue", "done")
	old := time.Now().UTC().Add(-48 * time.Hour).Format(time.RFC3339)
	write(t, s, "archive", oldID, "job.json", `{"id":"`+oldID+`","created_at":"`+old+`"}`)
	write(t, s, "done", doneID, "job.json", `{"id":"`+doneID+`","created_at":"`+old+`"}`)
	if err := s.Prune(24 * time.Hour); err != nil {
		t.Fatal(err)
	}
	if exists(s, "archive", oldID, "job.json") {
		t.Error("old archive kept")
	}
	if !exists(s, "archive", newID, "job.json") || !exists(s, "done", doneID, "job.json") {
		t.Error("removed too much")
	}
}

func TestPruneFallsBackToMtime(t *testing.T) {
	s := newStore(t)
	id := enqueue(t, s)
	move(t, s, id, "queue", "archive")
	if err := os.Remove(filepath.Join(s.Root, "archive", id, "job.json")); err != nil {
		t.Fatal(err)
	}
	past := time.Now().Add(-48 * time.Hour)
	if err := os.Chtimes(filepath.Join(s.Root, "archive", id), past, past); err != nil {
		t.Fatal(err)
	}
	if err := s.Prune(24 * time.Hour); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Lstat(filepath.Join(s.Root, "archive", id)); err == nil {
		t.Error("not pruned")
	}
}

func TestInvalidIDsRejected(t *testing.T) {
	s := newStore(t)
	for _, id := range []string{"", "..", "../x", "20200101T000000Z-deadbeef/..", "20200101T000000Z-DEADBEEF", "x"} {
		if _, err := s.ReadResult(id); err != ErrInvalidID {
			t.Errorf("ReadResult(%q): %v", id, err)
		}
		if _, err := s.Images(id); err != ErrInvalidID {
			t.Errorf("Images(%q): %v", id, err)
		}
		if _, err := s.MarkMealieError(id, "x"); err != ErrInvalidID {
			t.Errorf("MarkMealieError(%q): %v", id, err)
		}
		if err := s.Fail(id, "x"); err != ErrInvalidID {
			t.Errorf("Fail(%q): %v", id, err)
		}
		if err := s.Archive(id, nil); err != ErrInvalidID {
			t.Errorf("Archive(%q): %v", id, err)
		}
		if err := s.Requeue(id); err != ErrInvalidID {
			t.Errorf("Requeue(%q): %v", id, err)
		}
	}
}

func TestSymlinksSkipped(t *testing.T) {
	s := newStore(t)
	id := enqueue(t, s)
	move(t, s, id, "queue", "done")
	secret := filepath.Join(t.TempDir(), "secret")
	os.WriteFile(secret, []byte(`{"contains_recipe":true}`), 0o600)
	if err := os.Symlink(secret, filepath.Join(s.Root, "done", id, "result.json")); err != nil {
		t.Fatal(err)
	}
	if _, err := s.ReadResult(id); err == nil {
		t.Error("followed symlinked result.json")
	}
	// Symlinked error.txt must not mark the job failed or leak its target.
	os.Symlink(secret, filepath.Join(s.Root, "done", id, "error.txt"))
	jobs, _ := s.List()
	if len(jobs) != 1 || jobs[0].Error != "" {
		t.Errorf("leaked: %+v", jobs)
	}
	// Symlinked job dirs are skipped entirely.
	other := t.TempDir()
	if err := os.Symlink(other, filepath.Join(s.Root, "queue", "20200101T000000Z-aaaaaaaa")); err != nil {
		t.Fatal(err)
	}
	jobs, _ = s.List()
	if len(jobs) != 1 {
		t.Errorf("symlinked dir listed: %+v", jobs)
	}
}

func TestRequeueRenameFailureKeepsJobInDone(t *testing.T) {
	s := newStore(t)
	id := enqueue(t, s)
	move(t, s, id, "queue", "done")
	write(t, s, "done", id, "error.txt", "boom")
	// A non-empty queue/<id> makes the rename fail.
	if err := os.MkdirAll(filepath.Join(s.Root, "queue", id, "blocker"), 0o750); err != nil {
		t.Fatal(err)
	}
	os.WriteFile(filepath.Join(s.Root, "queue", id, "blocker", "x"), []byte("x"), 0o640)
	if err := s.Requeue(id); err == nil {
		t.Fatal("want rename failure")
	}
	if err := s.Init(); err != nil {
		t.Fatal(err)
	}
	if !exists(s, "done", id, "1.jpg") || !exists(s, "done", id, "failed.txt") {
		t.Error("expected job still failed in done/ with its photos")
	}
	if exists(s, "done", id, "error.txt") {
		t.Error("error.txt not cleared")
	}
	if got := mustList(t, s); len(got) != 1 || got[0].State != "failed" || got[0].Error != "boom" {
		t.Errorf("list %+v", got)
	}
}

func TestRequeueCleanupFailureKeepsJobFailed(t *testing.T) {
	s := newStore(t)
	id := enqueue(t, s)
	move(t, s, id, "queue", "done")
	write(t, s, "done", id, "failed.txt", "boom")
	// A non-empty directory where a run-state file should be makes cleanup fail.
	os.MkdirAll(filepath.Join(s.Root, "done", id, ".attempts", "x"), 0o750)
	if err := s.Requeue(id); err == nil {
		t.Fatal("want cleanup failure")
	}
	if err := s.Init(); err != nil {
		t.Fatal(err)
	}
	if !exists(s, "done", id, "1.jpg") || !exists(s, "done", id, "failed.txt") {
		t.Error("expected job still failed in done/ with its photos")
	}
}

func TestRequeueMealieRemovesFailedLast(t *testing.T) {
	s := newStore(t)
	id := enqueue(t, s)
	move(t, s, id, "queue", "done")
	for f, c := range map[string]string{"result.json": "{}", "failed.txt": "x", "mealie_error.txt": "x"} {
		write(t, s, "done", id, f, c)
	}
	os.MkdirAll(filepath.Join(s.Root, "done", id, "mealie_tries", "x"), 0o750)
	if err := s.Requeue(id); err == nil {
		t.Fatal("want cleanup failure")
	}
	if !exists(s, "done", id, "failed.txt") {
		t.Error("failed.txt removed before the reset finished")
	}
}

func TestRequeueLargeResultIsMealieRetry(t *testing.T) {
	s := newStore(t)
	id := enqueue(t, s)
	move(t, s, id, "queue", "done")
	big := `{"pad":"` + strings.Repeat("a", maxTextSize+1) + `"}`
	for f, c := range map[string]string{"result.json": big, "created.json": `{"recipes":[]}`, "failed.txt": "x", "mealie_error.txt": "x"} {
		write(t, s, "done", id, f, c)
	}
	if err := s.Requeue(id); err != nil {
		t.Fatal(err)
	}
	if !exists(s, "done", id, "result.json") || !exists(s, "done", id, "created.json") || exists(s, "queue", id, "job.json") {
		t.Fatal("large result treated as a runner failure")
	}
}

func TestPruneRemovesOldFailedJobs(t *testing.T) {
	s := newStore(t)
	oldFailed, newFailed, oldPending := enqueue(t, s), enqueue(t, s), enqueue(t, s)
	old := time.Now().UTC().Add(-48 * time.Hour).Format(time.RFC3339)
	for _, id := range []string{oldFailed, newFailed, oldPending} {
		move(t, s, id, "queue", "done")
	}
	for _, id := range []string{oldFailed, oldPending} {
		write(t, s, "done", id, "job.json", `{"id":"`+id+`","created_at":"`+old+`"}`)
	}
	write(t, s, "done", oldFailed, "failed.txt", "x")
	write(t, s, "done", newFailed, "failed.txt", "x")
	stale := time.Now().Add(-48 * time.Hour)
	if err := os.Chtimes(filepath.Join(s.Root, "done", oldFailed, "failed.txt"), stale, stale); err != nil {
		t.Fatal(err)
	}
	write(t, s, "done", oldPending, "error.txt", "x")
	if err := s.Prune(24 * time.Hour); err != nil {
		t.Fatal(err)
	}
	if exists(s, "done", oldFailed, "job.json") {
		t.Error("old failed job kept")
	}
	if !exists(s, "done", newFailed, "job.json") || !exists(s, "done", oldPending, "job.json") {
		t.Error("removed too much")
	}
}

func TestSuffixedIDs(t *testing.T) {
	s := newStore(t)
	id := enqueue(t, s)
	sfx := id + "-2"
	move(t, s, id, "queue", "done")
	if err := os.Rename(filepath.Join(s.Root, "done", id), filepath.Join(s.Root, "done", sfx)); err != nil {
		t.Fatal(err)
	}
	write(t, s, "done", sfx, "result.json", `{"contains_recipe":true}`)
	done, err := s.Done()
	if err != nil || len(done) != 1 || done[0].ID != sfx {
		t.Fatalf("%+v %v", done, err)
	}
	if r, err := s.ReadResult(sfx); err != nil || !r.ContainsRecipe {
		t.Fatalf("%+v %v", r, err)
	}
	if err := s.Archive(sfx, []string{"a"}); err != nil {
		t.Fatal(err)
	}
	if err := s.Prune(-time.Hour); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Lstat(filepath.Join(s.Root, "archive", sfx)); err == nil {
		t.Error("suffixed archive not pruned")
	}
}

func TestListDedupesKeepingLaterStage(t *testing.T) {
	s := newStore(t)
	id := enqueue(t, s)
	dst := filepath.Join(s.Root, "work", id)
	if err := os.Mkdir(dst, 0o750); err != nil {
		t.Fatal(err)
	}
	os.WriteFile(filepath.Join(dst, "job.json"), []byte(`{}`), 0o640)
	jobs, err := s.List()
	if err != nil || len(jobs) != 1 || jobs[0].State != "reading" {
		t.Fatalf("%+v %v", jobs, err)
	}
}

func TestMessagesTruncated(t *testing.T) {
	s := newStore(t)
	id := enqueue(t, s)
	move(t, s, id, "queue", "done")
	long := strings.Repeat("x", 100<<10)
	if err := s.Fail(id, long); err != nil {
		t.Fatal(err)
	}
	jobs, _ := s.List()
	if len(jobs) != 1 || jobs[0].State != "failed" || len(jobs[0].Error) != 4<<10 {
		t.Fatalf("state/len wrong: %q %d", jobs[0].State, len(jobs[0].Error))
	}
}

func TestCreatedAndNotifiedMarkers(t *testing.T) {
	s := newStore(t)
	id := enqueue(t, s)
	move(t, s, id, "queue", "done")
	if got, err := s.Created(id); err != nil || got != nil {
		t.Fatalf("empty Created = %v %v", got, err)
	}
	if err := s.RecordCreated(id, []CreatedRecipe{{Slug: "a"}, {Slug: "b", Duplicate: true}}); err != nil {
		t.Fatal(err)
	}
	if err := s.RecordCreated(id, []CreatedRecipe{{Slug: "a"}, {Slug: "b", Duplicate: true}, {Slug: "c"}}); err != nil {
		t.Fatal(err)
	}
	if got, _ := s.Created(id); !(len(got) == 3 && got[1].Slug == "b" && got[1].Duplicate && !got[2].Duplicate) {
		t.Fatalf("Created = %v", got)
	}
	if n, _ := s.Notified(id); n {
		t.Fatal("notified before mark")
	}
	if err := s.MarkNotified(id); err != nil {
		t.Fatal(err)
	}
	if n, _ := s.Notified(id); !n {
		t.Fatal("not notified after mark")
	}
	when := time.Date(2030, 1, 2, 3, 4, 5, 0, time.UTC)
	if err := s.SetRetryAfter(id, when); err != nil {
		t.Fatal(err)
	}
	if got, _ := s.RetryAfter(id); !got.Equal(when) {
		t.Fatalf("RetryAfter = %v", got)
	}
	write(t, s, "done", id, "failed.txt", "x")
	if err := s.Requeue(id); err != nil {
		t.Fatal(err)
	}
	if exists(s, "queue", id, "created.json") || exists(s, "queue", id, "notified") || exists(s, "queue", id, "mealie_retry_at") {
		t.Fatal("Requeue left run state")
	}
}

func TestInitRemovesStaleTmp(t *testing.T) {
	s := newStore(t)
	if err := s.Init(); err != nil {
		t.Fatal(err)
	}
	stale := filepath.Join(s.Root, "tmp", "20200101T000000Z-aaaaaaaa")
	if err := os.MkdirAll(stale, 0o750); err != nil {
		t.Fatal(err)
	}
	os.WriteFile(filepath.Join(stale, "x"), []byte("x"), 0o640)
	if err := s.Init(); err != nil {
		t.Fatal(err)
	}
	if entries, _ := os.ReadDir(filepath.Join(s.Root, "tmp")); len(entries) != 0 {
		t.Fatalf("tmp not cleared: %v", entries)
	}
}

func TestDoubleCollisionSuffixAccepted(t *testing.T) {
	for _, id := range []string{"20200101T000000Z-aaaaaaaa-1-1", "20200101T000000Z-aaaaaaaa-2"} {
		if !idPattern.MatchString(id) {
			t.Errorf("%q rejected", id)
		}
	}
	if idPattern.MatchString("20200101T000000Z-aaaaaaaa-") {
		t.Error("trailing dash accepted")
	}
}

func TestInitCreatesRootAndStageDirs(t *testing.T) {
	root := filepath.Join(t.TempDir(), "imports")
	if err := (Store{Root: root}).Init(); err != nil {
		t.Fatal(err)
	}
	for _, d := range []string{"tmp", "queue", "work", "done", "archive"} {
		if fi, err := os.Stat(filepath.Join(root, d)); err != nil || !fi.IsDir() {
			t.Errorf("%s missing: %v", d, err)
		}
	}
}

func TestListTitlesFromResult(t *testing.T) {
	s := newStore(t)
	id := enqueue(t, s)
	move(t, s, id, "queue", "done")
	write(t, s, "done", id, "result.json", `{"contains_recipe":true,"recipes":[{"name":" Soup "},{"name":""},{"name":"Bread"}]}`)
	jobs, err := s.List()
	if err != nil || len(jobs) != 1 || !reflect.DeepEqual(jobs[0].Titles, []string{"Soup", "Bread"}) {
		t.Fatalf("%+v %v", jobs, err)
	}
	if err := s.Archive(id, []string{"soup", "bread"}); err != nil {
		t.Fatal(err)
	}
	jobs, _ = s.List()
	if !reflect.DeepEqual(jobs[0].Titles, []string{"Soup", "Bread"}) {
		t.Fatalf("archived titles %v", jobs[0].Titles)
	}
	id2 := enqueue(t, s)
	for _, j := range mustList(t, s) {
		if j.ID == id2 && j.Titles != nil {
			t.Fatalf("queued job has titles %v", j.Titles)
		}
	}
}

func mustList(t *testing.T, s Store) []Job {
	t.Helper()
	jobs, err := s.List()
	if err != nil {
		t.Fatal(err)
	}
	return jobs
}

func TestPruneKeepsRecentlyFailedOldUpload(t *testing.T) {
	s := newStore(t)
	id := enqueue(t, s)
	move(t, s, id, "queue", "done")
	old := time.Now().UTC().Add(-48 * time.Hour).Format(time.RFC3339)
	write(t, s, "done", id, "job.json", `{"id":"`+id+`","created_at":"`+old+`"}`)
	write(t, s, "done", id, "failed.txt", "x")
	if err := s.Prune(24 * time.Hour); err != nil {
		t.Fatal(err)
	}
	if !exists(s, "done", id, "job.json") {
		t.Error("job pruned by upload time, not failure time")
	}
}

func TestRequeueLeavesNoFailedTxtInQueue(t *testing.T) {
	s := newStore(t)
	id := enqueue(t, s)
	move(t, s, id, "queue", "done")
	write(t, s, "done", id, "error.txt", "boom")
	if err := s.Requeue(id); err != nil {
		t.Fatal(err)
	}
	if exists(s, "queue", id, "failed.txt") || !exists(s, "queue", id, "1.jpg") {
		t.Error("queue/ job should carry its photos and no failed.txt")
	}
}

func TestDoneReturnsEmptyJobAfterGrace(t *testing.T) {
	s := newStore(t)
	id := enqueue(t, s)
	move(t, s, id, "queue", "done")
	if jobs, _ := s.Done(); len(jobs) != 0 {
		t.Fatalf("fresh empty job should be skipped: %+v", jobs)
	}
	old := time.Now().Add(-2 * requeueGrace)
	if err := os.Chtimes(filepath.Join(s.Root, "done", id), old, old); err != nil {
		t.Fatal(err)
	}
	if jobs, _ := s.Done(); len(jobs) != 1 {
		t.Fatalf("stale empty job should be returned so it can be failed: %+v", jobs)
	}
}
