// Package processor turns finished photo-import jobs (done/) into Mealie
// recipes, archives them and notifies the uploader.
package processor

import (
	"context"
	"errors"
	"fmt"
	"log"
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
}

// Run ticks every Interval and prunes old archives daily, until ctx ends.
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
	res, err := p.Store.ReadResult(j.ID)
	if err != nil {
		return p.fail(j, "Could not read the extraction result: "+err.Error())
	}
	if !res.ContainsRecipe || len(res.Recipes) == 0 {
		return p.fail(j, noRecipeMsg)
	}
	slugs, err := p.createAll(ctx, j, res)
	if err != nil {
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
		return nil
	}
	if err := p.Store.Archive(j.ID, slugs); err != nil {
		return err
	}
	p.notifySuccess(j, res, slugs)
	return nil
}

// createAll creates (or reuses) every recipe in the job and returns the
// slugs in recipe order.
func (p *Processor) createAll(ctx context.Context, j recipeimport.Job, res recipeimport.ExtractResult) ([]string, error) {
	if err := p.Mealie.Wake(ctx); err != nil {
		return nil, err
	}
	images, err := p.Store.Images(j.ID)
	if err != nil {
		return nil, err
	}
	slugs, err := p.Store.Created(j.ID)
	if err != nil {
		return nil, err
	}
	for i, rr := range res.Recipes {
		mr := recipeimport.ToMealie(rr, j.Meta.Book)
		if i >= len(slugs) {
			dup, err := p.Mealie.NameExists(ctx, mr.Name)
			if err != nil {
				return nil, err
			}
			if dup {
				mr.Tags = append(mr.Tags, "possible-duplicate")
			}
			slug, err := p.Mealie.CreateEmpty(ctx, mr.Name)
			if err != nil {
				return nil, err
			}
			slugs = append(slugs, slug)
			if err := p.Store.RecordCreated(j.ID, slugs); err != nil {
				return nil, err
			}
		}
		slug := slugs[i]
		if err := p.Mealie.UpdateRecipe(ctx, slug, mr); err != nil {
			return nil, err
		}
		for n, img := range images {
			if err := p.Mealie.UploadAsset(ctx, slug, "page-"+strconv.Itoa(n+1), img); err != nil {
				return nil, err
			}
		}
		if err := p.setDishImage(ctx, slug, rr, images); err != nil {
			return nil, err
		}
	}
	return slugs, nil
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
	if done, err := p.Store.Notified(j.ID); err != nil || done {
		return
	}
	if err := p.Store.MarkNotified(j.ID); err != nil {
		return
	}
	if p.Notify != nil && n.UserSub != "" {
		p.Notify(n)
	}
}

// notifySuccess runs after Archive, so it is at-most-once without a marker.
func (p *Processor) notifySuccess(j recipeimport.Job, res recipeimport.ExtractResult, slugs []string) {
	if p.Notify == nil || j.Meta.UserSub == "" || len(slugs) == 0 {
		return
	}
	first := recipeimport.ToMealie(res.Recipes[0], j.Meta.Book)
	title := "Recipe added: " + first.Name
	if n := len(res.Recipes); n > 1 {
		title = fmt.Sprintf("Recipes added: %s + %d more", first.Name, n-1)
	}
	p.Notify(Notice{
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
