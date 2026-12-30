# Meal Planner

A mobile-focused Progressive Web App for meal planning that integrates with Apple Calendar via CalDAV and supports offline usage.

## Features

- Calendar view with Apple Calendar integration (via CalDAV)
- Meal notes with auto-save
- Itemization tracking (mark meals as added to your shopping list)
- Drag and drop meals between days (with touch support on mobile)
- Pantry management - track ingredients you have on hand
- Future meal ideas - save meal ideas to schedule later
- Lists - shareable sectioned checklists with per-list tags and progress
- Tasks - recency-tracked task groups ("when did I last do this?") with due reminders
- Dark mode
- PWA support - install on your phone's home screen
- Offline support - works without internet, syncs when back online
  - Background caching of 1 week past and 3 weeks future for seamless offline access
  - Queued changes sync automatically when back online
- Recipe Keeper sync - optional two-way mirror of a Recipe Keeper shopping list, showing which recipe each grocery item came from (`docs/recipe-keeper-api.md`)
- Prometheus metrics on their own port, for the sync loop and connected clients
- SSO via any OIDC provider (Authelia, Authentik, Keycloak, …) and/or built-in username/password login
- Optional frontend performance logging (console-gated)

## Tech Stack

- **Backend**: Go, PostgreSQL, GORM
- **Frontend**: React, TypeScript, Tailwind CSS, Vite
- **Auth**: any OIDC provider and/or username/password — see [docs/auth.md](docs/auth.md)
- **Containerization**: Docker Compose

## Quick Start (Docker)

1. Copy the example environment file:
   ```bash
   cp .env.example .env
   ```

2. Edit `.env` with your configuration (see [Configuration](#configuration))

3. Start the app (pulls the published image):
   ```bash
   docker compose up -d
   ```
   Or build from source:
   ```bash
   docker compose -f docker-compose-dev.yml up -d --build
   ```

4. Visit http://localhost:8000

## Authentication & Creating Users

Full details in [docs/auth.md](docs/auth.md). The short version: there is **no
self-registration** — this is deliberate. Accounts come into existence one of
three ways:

- **OIDC (recommended)**: configure `OIDC_ISSUER`/`OIDC_CLIENT_ID`/
  `OIDC_CLIENT_SECRET` for any spec-compliant provider. Users are created
  automatically on their first successful login — the provider decides who
  gets in.
- **Username/password**: enabled by default (`PASSWORD_AUTH_ENABLED=false` to
  disable). Credentials are created by the operator, never from the login
  screen:
  ```bash
  # Docker (prompts for the password; or pass PASSWORD=... in the env)
  docker compose exec app ./server -set-password you@example.com

  # From source
  go run ./backend/cmd/server -set-password you@example.com
  ```
  Signed-in users can also set their own password under
  **Settings → Password sign-in → Set password** (handy before switching
  OIDC providers).
- **Local dev**: with OIDC unset and a localhost `FRONTEND_URL`, visit
  `/api/auth/dev-login` to sign in as `dev-user` with zero setup.

Accounts are keyed by email across methods: a password login and an OIDC
login with the same email are the same account, and switching OIDC providers
keeps all data (see "Identity model" in docs/auth.md). For a fresh
password-only install, run `-set-password` once per household member, then
sign in through the login form.

## Local Development

For faster development with hot-reload, run the backend and frontend separately.

### Prerequisites

- Go 1.26+
- Node.js 20+
- PostgreSQL (or use Docker for just the database)

### Database

Start just the PostgreSQL container:
```bash
docker compose up db
```

### Backend

```bash
# Run from the project root so .env is loaded
go run ./backend/cmd/server
```

No local PostgreSQL? Run a throwaway embedded one:
```bash
cd backend && go run ./cmd/devpg -port 5433
# then: POSTGRES_HOST=localhost POSTGRES_PORT=5433 POSTGRES_USER=dev \
#       POSTGRES_PASSWORD=dev go run ./backend/cmd/server
```

The backend will be available at http://localhost:8000

### Frontend

```bash
cd frontend

# Install dependencies
npm install

# Run with hot-reload
npm run dev
```

The frontend will be available at http://localhost:5173 (proxies API requests to backend)

### Dev Deployment (persistent stack over real TLS)

For a longer-lived dev stack — including running from a git worktree — bring it up with:

```bash
docker compose up -d --build
```

`.env` sets `COMPOSE_FILE=docker-compose-dev.yml:docker-compose-dev.override.yml`, so plain `docker compose` chains both files automatically; no `-f` flags needed.

- **Set `COMPOSE_PROJECT_NAME=meal-planner` in `.env`.** Docker Compose otherwise derives its project name from the current directory, and a git worktree has a different directory name than the main checkout — so without this it silently creates its own brand-new, empty database volume instead of attaching the existing one. Symptom if it's missing: the app comes up healthy, but all your data appears to be gone — an empty database is indistinguishable from a legitimate first-run import.
- `docker-compose-dev.override.yml` is gitignored and deployment-specific (Traefik labels plus the external `proxy`/`external` networks). It must be copied into a new worktree for the dev stack to route there — it isn't checked into git by design.
- This stack is served over real TLS at its own hostname (e.g. `meal-planner-dev.yourdomain.com`), so normal OIDC login works unchanged — it's how the app actually gets tested on mobile devices.
- **Rebuild after any frontend change.** The Docker image bakes in the already-built frontend, so `docker compose up -d --build` is required to pick up UI changes — without `--build` you're testing whatever frontend was baked in last.

### Testing with ngrok/tunnels

To test on mobile devices or share your local dev server via ngrok:

**Frontend:**
```bash
ALLOW_TUNNEL=true npm run dev
```

**Backend:**
```bash
ALLOW_TUNNEL=true FRONTEND_URL=https://your-ngrok-url.ngrok-free.dev \
  OIDC_REDIRECT_URI=https://your-ngrok-url.ngrok-free.dev/api/auth/callback \
  go run ./backend/cmd/server
```

You can also setup the .env with necessary values and run
```bash
docker compose up -d --build # --build forces a fresh build
ngrok http 8000. # serves the app over the ngrok tunnel which works with SSO
```

**Important:** You also need to add the ngrok callback URL to your OIDC provider's allowed redirect URIs.

The `ALLOW_TUNNEL=true` flag:
- **Frontend**: Allows Vite to accept requests from `.ngrok-free.dev` and `.ngrok.io` domains
- **Backend**: Relaxes security validation and configures session cookies for cross-site use (ngrok uses HTTPS)

### Frontend Performance Logging

Frontend request/render timing logs are disabled by default. Enable them from the browser console:

```js
mealPlannerPerf.enable()
// mealPlannerPerf.disable()
// mealPlannerPerf.isEnabled()
```

When enabled, the console will log:
- API request duration and JSON parse time.
- Calendar days/events render timing (measured to next paint).

### Development Auth Flow

When developing locally with the frontend on port 5173:
- Set `OIDC_REDIRECT_URI=http://localhost:8000/api/auth/callback` in `.env`
- Set `FRONTEND_URL=http://localhost:5173` in `.env`
- Configure your OIDC provider to allow redirect to `http://localhost:8000/api/auth/callback` (or skip OIDC entirely and use dev-login / password auth)

## Testing

This project includes comprehensive test suites for both frontend and backend components to prevent regressions and ensure code quality.

### Quick Test Run

To run all tests with a single command:

```bash
./run-tests.sh
```

**Available options:**
```bash
./run-tests.sh --help              # Show all options
./run-tests.sh --skip-deps         # Skip dependency installation
./run-tests.sh --frontend-only     # Run only frontend tests
./run-tests.sh --backend-only      # Run only backend tests  
./run-tests.sh --integration       # Include integration tests
```

### Frontend Tests

The frontend uses **Vitest** with **React Testing Library** for comprehensive component and utility testing.

```bash
cd frontend

# Run tests in watch mode (development)
npm test

# Run all tests once
npm run test:run

# Run tests with coverage report
npm run test:coverage

# Run tests with UI interface
npm run test:ui
```

**Test Coverage:**
- ✅ **Components**: Settings modal, meal items, rich text editor, day cards
- ✅ **Hooks**: Settings management, dark mode, online status detection
- ✅ **Utilities**: Auto-linking URLs, HTML processing
- ✅ **User Interactions**: Click handlers, form inputs, keyboard navigation
- ✅ **Edge Cases**: Error handling, malformed data, XSS prevention

**Coverage Reports:**
- Terminal: Displayed after `npm run test:coverage`
- HTML: `frontend/coverage/index.html`

### Backend Tests

The backend uses Go's standard **testing** package with an in-memory SQLite HTTP test harness, plus an embedded-Postgres integration test that exercises the production database dialect.

```bash
cd backend

# Run all tests
go test ./...

# Verbose output
go test -v ./...

# With coverage
go test -coverprofile=coverage.out ./... && go tool cover -html=coverage.out

# Tests matching a pattern
go test -run Tracker ./...

# Skip the (slower) embedded-Postgres integration test
go test -short ./...
```

**Test Coverage:**
- ✅ **API Endpoints**: Days, meal notes, grocery, pantry, tracker, authentication, calendar events
- ✅ **Database Models**: relationships, cascade deletes, migrations
- ✅ **Authentication**: OIDC flow, session signing/expiry, protected routes
- ✅ **External Services**: Calendar integration, iCal/CalDAV parsing
- ✅ **Realtime**: SSE broadcasting, per-user filtering
- ✅ **Error Handling**: validation, malformed data, offline/concurrency edge cases

**Coverage Reports:**
- Terminal: `go tool cover -func=coverage.out`
- HTML: `go tool cover -html=coverage.out`

### Test Categories

**1. Unit Tests**
- Individual functions and components
- Mock external dependencies
- Fast execution (< 1s per test)

**2. Integration Tests**
- API endpoints with database
- Component interactions
- Authentication flows

**3. Edge Case Tests**
- Malformed data handling
- Network failures
- Large data sets
- XSS and security scenarios

### Continuous Integration

Tests are designed for CI environments:

```yaml
# Example GitHub Actions workflow
name: Tests
on: [push, pull_request]
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v3
      - run: ./run-tests.sh --skip-deps
```

### Debugging on a real phone (the on-device trace overlay)

Some bugs only exist on an iPhone — anything involving the virtual keyboard,
the visual viewport, or Safari's focus behaviour has no desktop equivalent,
and the PWA has no console you can open. The technique that cracked the
"page jumps when the keyboard closes" family of bugs, after two blind fixes
had missed, was **a temporary in-app log overlay**, and it is worth
rebuilding the next time a device-only bug appears:

- A tiny ring-buffer module (`kbLog(what, detail)`) plus a fixed-position
  overlay component with **copy** and **clear** buttons, so a trace can be
  pasted straight out of the phone and into a chat or an issue.
- Gate it on a query parameter remembered for the session
  (`?kbdebug=1` → `sessionStorage`), so in-app navigation keeps it on and
  nothing ships to ordinary users.
- Log the **raw browser signals** first (`focusin`/`focusout` with
  `document.activeElement`, `visualViewport` resize/scroll, `innerHeight`
  vs `visualViewport.height`), then your own handlers' decisions beside
  them. The gap between "what the browser did" and "what our code decided"
  is where the answer is.
- Dump structure as the browser sees it, not as the JSX reads — e.g.
  `Array.from(form.elements)` with each control's `disabled`/`readOnly`/
  `tabIndex`/`offsetParent === null` flags.

It paid for itself immediately. Three measured facts, none of which was
guessable from the desktop, each overturning an assumption a fix had been
built on: iOS's keyboard-dismiss key fires an **ordinary `focusout` with
focus landing on `<body>`** (it does not keep focus); `window.innerHeight`
**shrinks with the keyboard** in a standalone PWA (`inner=451 vv=451`), so
live gap detection reads zero with the keyboard plainly up; and the scroll
restore was looking for a `[data-day-date]` anchor that exists only on the
Meals tab (`anchorFound=false cards=0`), which was the whole of "the page
scrolls to the top".

Delete the instrumentation with the fix — it is a diagnostic, not a
feature. See the iOS keyboard notes in `CLAUDE.md` for what the traces
established.

### Test Development Guidelines

**Frontend:**
```tsx
// Use React Testing Library patterns
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

it('handles user interaction', async () => {
  const user = userEvent.setup()
  render(<MyComponent />)
  
  await user.click(screen.getByRole('button'))
  expect(screen.getByText('Expected result')).toBeInTheDocument()
})
```

**Backend:**
```go
// Use the shared harness (backend/internal/app/harness_test.go):
// in-memory SQLite + signed-cookie auth + SSE collector
func TestAPIEndpoint(t *testing.T) {
    ta := newTestApp(t)
    resp := ta.GET("/api/endpoint")
    if resp.Status != 200 {
        t.Fatalf("status = %d", resp.Status)
    }
}
```

**Coverage Requirements:**
- **Statements**: >90%
- **Branches**: >85% 
- **Functions**: >90%
- **Critical paths**: 100%

For detailed testing documentation, see [TESTING.md](frontend/TESTING.md).

## Configuration

Create a `.env` file based on the `.env.example` file

## Building and Pushing to Docker Hub

You can find docker builds here https://hub.docker.com/repository/docker/evcallia/meal-planner/tags.

**Automated (preferred):** pushing a version tag builds and pushes the multiarch image via GitHub Actions (`.github/workflows/release.yml`), tagged with the git tag plus `latest`:
```bash
git tag v2.0.0
git push origin v2.0.0
```
Requires a `dockerhub` environment (Settings → Environments) holding the `DOCKERHUB_USERNAME` / `DOCKERHUB_TOKEN` secrets (use a Docker Hub access token, not your password), with deployment tags restricted to `v*`.

**Manual (fallback):** 

1. Log in to Docker Hub:
   ```bash
   docker login
   ```

2. Build and push the image (multiarch):
   ```bash
   docker buildx create --name multiarch --driver docker-container --bootstrap
   docker buildx build --builder multiarch --platform linux/amd64,linux/arm64 -t evcallia/meal-planner:{TAG} --push .
   ```

3. `docker-compose.yml` already runs the published image (`evcallia/meal-planner:${APP_VERSION:-v2.10.0}`) — bump the default tag (or set `APP_VERSION`) after pushing. `docker-compose-dev.yml` always builds fresh from source instead.

## PWA Installation

### iOS
1. Open the app in Safari
2. Tap the Share button
3. Tap "Add to Home Screen"

### Android
1. Open the app in Chrome
2. Tap the menu (three dots)
3. Tap "Add to Home screen"

## License

This project is licensed under CC BY-NC 4.0 - free to use and modify for non-commercial purposes. See [LICENSE](LICENSE) for details.

**USE AT YOUR OWN RISK.**
