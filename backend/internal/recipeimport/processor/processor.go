// Package processor turns finished photo-import jobs (done/) into Mealie
// recipes, archives them and notifies the uploader.
package processor

import (
	"context"
	"errors"
	"fmt"
	"log"
	"runtime/debug"
	"strconv"
	"strings"
	"time"

	"mealplanner/internal/mealie"
	"mealplanner/internal/recipeimport"
)

const (
	noRecipeMsg      = "No recipe found on these pages"
	failURL          = "/?view=recipe-import"
	maxNotifyBody    = 200
	archiveRetention = 30 * 24 * time.Hour
	pruneEvery       = 24 * time.Hour
)

// Notice is one push to send to a job's uploader. ID is the job id.
type Notice struct {
	UserSub, JobID, Title, Body, URL string
}

// Processor handles jobs in done/. A job whose Mealie calls fail stays in
// done/ with mealie_error.txt and is retried on the next tick, reusing any
// recipes already created for it.
type Processor struct {
	Store          recipeimport.Store
	Mealie         mealie.Mealie
	Notify         func(Notice)
	PublicURL      string // base for recipe links in notifications
	Interval       time.Duration
	MaxMealieTries int
	// RetryDelays[n-1] is the wait after the nth Mealie failure (last entry
	// repeats); nil means defaultDelays.
	RetryDelays []time.Duration
	Now         func() time.Time // nil means time.Now
}

var defaultDelays = []time.Duration{10 * time.Second, 30 * time.Second, 2 * time.Minute, 10 * time.Minute}

func (p *Processor) now() time.Time {
	if p.Now != nil {
		return p.Now()
	}
	return time.Now()
}

func (p *Processor) delay(tries int) time.Duration {
	d := p.RetryDelays
	if d == nil {
		d = defaultDelays
	}
	if len(d) == 0 {
		return 0
	}
	if tries < 1 {
		tries = 1
	}
	if tries > len(d) {
		tries = len(d)
	}
	return d[tries-1]
}

// Run ticks every Interval and prunes old archived and failed jobs daily,
// until ctx ends.
func (p *Processor) Run(ctx context.Context) {
	interval := p.Interval
	if interval <= 0 {
		interval = 3 * time.Second
	}
	t := time.NewTicker(interval)
	defer t.Stop()
	var lastPrune time.Time
	for {
		if time.Since(lastPrune) >= pruneEvery {
			lastPrune = time.Now()
			if err := p.Store.Prune(archiveRetention); err != nil {
				log.Printf("recipe import: prune: %v", err)
			}
		}
		if err := p.ProcessOnce(ctx); err != nil && ctx.Err() == nil {
			log.Printf("recipe import: %v", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

// ProcessOnce handles every job currently in done/, oldest first. Per-job
// store errors are joined; one bad job does not block the others.
func (p *Processor) ProcessOnce(ctx context.Context) error {
	jobs, err := p.Store.Done()
	if err != nil {
		return err
	}
	var errs []error
	for i := len(jobs) - 1; i >= 0; i-- {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if err := p.process(ctx, jobs[i]); err != nil {
			errs = append(errs, fmt.Errorf("job %s: %w", jobs[i].ID, err))
		}
	}
	return errors.Join(errs...)
}

func (p *Processor) maxTries() int {
	if p.MaxMealieTries > 0 {
		return p.MaxMealieTries
	}
	return 5
}

func (p *Processor) process(ctx context.Context, j recipeimport.Job) error {
	if j.State == "failed" {
		return p.fail(j, j.Error)
	}
	if at, err := p.Store.RetryAfter(j.ID); err == nil && p.now().Before(at) {
		return nil
	}
	res, err := p.Store.ReadResult(j.ID)
	if err != nil {
		return p.fail(j, "Could not read the extraction result: "+err.Error())
	}
	if !res.ContainsRecipe || len(res.Recipes) == 0 {
		return p.fail(j, noRecipeMsg)
	}
	slugs, err := p.createAll(ctx, j, res)
	if err == nil {
		if err = p.Store.Archive(j.ID, slugs); err == nil {
			p.notifySuccess(j, res, slugs)
			return nil
		}
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	tries, merr := p.Store.MarkMealieError(j.ID, err.Error())
	if merr != nil {
		return merr
	}
	if tries >= p.maxTries() {
		return p.fail(j, err.Error())
	}
	return p.Store.SetRetryAfter(j.ID, p.now().Add(p.delay(tries)))
}

// createAll creates (or reuses) every recipe in the job and returns the
// slugs in recipe order. A panic is returned as an error.
func (p *Processor) createAll(ctx context.Context, j recipeimport.Job, res recipeimport.ExtractResult) (slugs []string, err error) {
	defer func() {
		if r := recover(); r != nil {
			log.Printf("recipe import: job %s panicked: %v\n%s", j.ID, r, debug.Stack())
			slugs, err = nil, fmt.Errorf("panic: %v", r)
		}
	}()
	if err := p.Mealie.Wake(ctx); err != nil {
		return nil, err
	}
	images, err := p.Store.Images(j.ID)
	if err != nil {
		return nil, err
	}
	created, err := p.Store.Created(j.ID)
	if err != nil {
		return nil, err
	}
	for i, rr := range res.Recipes {
		mr := toMealie(rr, j.Meta.Book)
		if i >= len(created) {
			dup, err := p.Mealie.NameExists(ctx, mr.Name)
			if err != nil {
				return nil, err
			}
			slug, err := p.Mealie.CreateEmpty(ctx, mr.Name)
			if err != nil {
				return nil, err
			}
			created = append(created, recipeimport.CreatedRecipe{Slug: slug, Duplicate: dup})
			if err := p.Store.RecordCreated(j.ID, created); err != nil {
				return nil, err
			}
		}
		slug := created[i].Slug
		if created[i].Duplicate {
			mr.Tags = append(mr.Tags, "possible-duplicate")
		}
		if err := p.Mealie.UpdateRecipe(ctx, slug, mr); err != nil {
			return nil, err
		}
		if err := p.uploadPages(ctx, slug, images); err != nil {
			return nil, err
		}
		if err := p.setDishImage(ctx, slug, rr, images); err != nil {
			return nil, err
		}
	}
	slugs = make([]string, len(created))
	for i, c := range created {
		slugs[i] = c.Slug
	}
	return slugs, nil
}

// uploadPages attaches each page photo once; Mealie appends a duplicate
// asset when the same name is uploaded again, so existing names are skipped.
func (p *Processor) uploadPages(ctx context.Context, slug string, images [][]byte) error {
	names, err := p.Mealie.AssetNames(ctx, slug)
	if err != nil {
		return err
	}
	have := make(map[string]bool, len(names))
	for _, n := range names {
		have[n] = true
	}
	for n, img := range images {
		name := "page-" + strconv.Itoa(n+1)
		if have[name] {
			continue
		}
		if err := p.Mealie.UploadAsset(ctx, slug, name, img); err != nil {
			return err
		}
	}
	return nil
}

// toMealie maps a recipe, naming an untitled one from its book and page.
func toMealie(rr recipeimport.RecipeResult, book string) recipeimport.MealieRecipe {
	mr := recipeimport.ToMealie(rr, book)
	if strings.TrimSpace(mr.Name) == "" {
		mr.Name = "Untitled recipe"
		page := ""
		if rr.Page != nil {
			page = strings.TrimSpace(*rr.Page)
		}
		if strings.TrimSpace(book) != "" && page != "" {
			mr.Name = "Untitled (" + mr.OrgURL + ")"
		}
	}
	return mr
}

// setDishImage sets the cover from the dish_photo crop; a bad page or box
// skips the cover only.
func (p *Processor) setDishImage(ctx context.Context, slug string, rr recipeimport.RecipeResult, images [][]byte) error {
	dp := rr.DishPhoto
	if dp == nil || dp.Page < 1 || dp.Page > len(images) {
		return nil
	}
	crop, err := CropJPEG(images[dp.Page-1], dp.Box)
	if err != nil {
		log.Printf("recipe import: skipping dish photo for %s: %v", slug, err)
		return nil
	}
	return p.Mealie.SetImage(ctx, slug, crop)
}

// fail announces the failure once, then marks the job failed. The marker
// comes first: a failed.txt job leaves Done() and would never be announced.
func (p *Processor) fail(j recipeimport.Job, reason string) error {
	p.notifyOnce(j, Notice{
		UserSub: j.Meta.UserSub, JobID: j.ID, Title: "Recipe import failed",
		Body: truncate(reason, maxNotifyBody), URL: failURL,
	})
	return p.Store.Fail(j.ID, reason)
}

func (p *Processor) notifyOnce(j recipeimport.Job, n Notice) {
	done, err := p.Store.Notified(j.ID)
	if err != nil {
		log.Printf("recipe import: job %s: notified check: %v", j.ID, err)
		return
	}
	if done {
		return
	}
	if err := p.Store.MarkNotified(j.ID); err != nil {
		log.Printf("recipe import: job %s: mark notified: %v", j.ID, err)
		return
	}
	p.send(n)
}

// send calls Notify, containing a panic from the push layer.
func (p *Processor) send(n Notice) {
	if p.Notify == nil || n.UserSub == "" {
		return
	}
	defer func() {
		if r := recover(); r != nil {
			log.Printf("recipe import: notify for job %s panicked: %v", n.JobID, r)
		}
	}()
	p.Notify(n)
}

// notifySuccess runs after Archive, so it is at-most-once without a marker.
func (p *Processor) notifySuccess(j recipeimport.Job, res recipeimport.ExtractResult, slugs []string) {
	if len(slugs) == 0 {
		return
	}
	first := toMealie(res.Recipes[0], j.Meta.Book)
	title := "Recipe added: " + first.Name
	if n := len(res.Recipes); n > 1 {
		title = fmt.Sprintf("Recipes added: %s + %d more", first.Name, n-1)
	}
	p.send(Notice{
		UserSub: j.Meta.UserSub, JobID: j.ID, Title: title, Body: first.OrgURL,
		URL: mealie.RecipeURL(p.PublicURL, slugs[0]),
	})
}

func truncate(s string, max int) string {
	s = strings.TrimSpace(s)
	r := []rune(s)
	if len(r) <= max {
		return s
	}
	return string(r[:max-1]) + "…"
}
