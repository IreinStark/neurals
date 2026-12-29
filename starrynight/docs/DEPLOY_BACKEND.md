# Putting the Django backend online

Vercel serves the web app only. Sign-in (password and Google), the gallery and share links all
live in Django, which Vercel reaches through the rewrites in `web/next.config.ts`
(`/accounts/*`, `/api/v2/*`, `/media/*`, `/s/*` → `NEXT_PUBLIC_DJANGO_URL`).

The image style models run in the browser, so the hosted backend can be the small "lite" build
(`ENABLE_ML=false`, no PyTorch): accounts, Google sign-in, gallery and sharing. Server-side video
jobs and live streaming stay on your own machine (`run-windows.ps1`).

**Video on the small server.** With `ENABLE_ML=false` the Video Upload page paints clips in the visitor's browser instead
(`web/src/studio/browserVideo.ts`), up to 60 seconds. It has no optical flow: only areas that stand still are smoothed, so the
61% flicker result belongs to the server version. Live Stream still needs a server with the painting models.

## 1. A database (free)

Hosts wipe their disk on every restart, so accounts must live in Postgres. For example Supabase
(free): create a project → **Connect** → copy the *Session pooler* connection string
(`postgresql://…`). Keep it private: it contains the database password.

## 2. The backend on Render (free)

1. render.com → **New → Blueprint** → pick this GitHub repo. It reads `render.yaml`
   (Docker build of `starrynight/Dockerfile`).
2. When asked, paste the database string into `DATABASE_URL`. `DJANGO_SECRET_KEY` is generated
   for you. Never put either in Git.
3. Wait for the deploy, then open `https://<your-service>.onrender.com/api/v2/health/`: it should
   answer `{"status": "ok", …}`.

Free Render services sleep after a while without visits; the first request then takes up to a
minute. Saved pictures are kept on the service's disk, which is wiped on redeploys: set
`MEDIA_STORAGE=s3` plus the bucket variables (see `settings.py`) to keep them for good.

## 3. Point Vercel at it

Vercel → project → **Settings → Environment Variables** (Production):

| Name | Value |
| --- | --- |
| `NEXT_PUBLIC_DJANGO_URL` | `https://<your-service>.onrender.com` (no trailing slash) |

Then **Deployments → … → Redeploy**. Rewrites are fixed at build time, so the variable only
takes effect after a new build.

### The board needs a sync server too

`/board` pages connect to PartyKit, which neither Vercel nor Render runs. Until it is hosted, boards on the
live site stay on "Can't reach sync server". They work on your own machine (`npm run dev` in `party/`).
To host it: `npx partykit deploy` in `party/`, set `NEXT_PUBLIC_PARTYKIT_HOST` in Vercel to the address it
prints, and redeploy. The hosted server refuses everyone until accounts are on (see [BOARD.md](./BOARD.md)).

## 4. Google Cloud Console

OAuth client → **Authorized JavaScript origins**: `https://neurals-mauve.vercel.app`
(plus `http://localhost:3000` and `http://localhost` for local runs). If the consent screen is in
"Testing", only its test users can sign in; publish it for everyone.

## Backend environment variables

| Variable | Required | Value on the live site |
| --- | --- | --- |
| `DJANGO_SECRET_KEY` | yes | long random string (Render generates it) |
| `DATABASE_URL` | yes | Postgres connection string |
| `ALLOWED_HOSTS` | yes | `neurals-mauve.vercel.app` (the Render host is added automatically) |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | for boards with accounts | The boards project, see `BOARD.md`. The key is a secret |
| `ENABLE_ADMIN` | no | `true` turns on Django's `/admin/`. Off on a public host, because its login has no guessing limit |
| `FRONTEND_URL` | yes | `https://neurals-mauve.vercel.app` (used in password-reset emails) |
| `PUBLIC_BASE_URL` | yes | `https://neurals-mauve.vercel.app` (used in share links) |
| `DJANGO_DEBUG` | no | `false` (the Dockerfile sets it) |
| `ENABLE_ML` | no | `false` in the Docker image; `true` locally |
| `GOOGLE_CLIENT_ID` | no | only to override `backend/google_client_id.txt` |
| `EMAIL_HOST`, `EMAIL_PORT`, `EMAIL_HOST_USER`, `EMAIL_HOST_PASSWORD`, `DEFAULT_FROM_EMAIL` | for reset emails | an SMTP account (e.g. a Gmail app password). Without them reset emails are only printed in the server log. |
| `AUTH_RATE_LIMIT` | no | sign-in attempts per address, default `30/min` |

Web (Vercel): `NEXT_PUBLIC_DJANGO_URL` (required), `NEXT_PUBLIC_GOOGLE_CLIENT_ID` (optional;
defaults to `backend/google_client_id.txt`).
