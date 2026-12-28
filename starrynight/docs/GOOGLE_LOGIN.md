# "Continue with Google"

## How it works

1. The sign-in dialog loads Google's official script (`accounts.google.com/gsi/client`) and draws
   Google's own button with the public client ID. The ID is built into the page at build time
   (`NEXT_PUBLIC_GOOGLE_CLIENT_ID`, or `backend/google_client_id.txt` if that isn't set), so the
   button doesn't need the backend to appear.
2. The person picks an account in Google's popup. Google hands the page a signed ID token.
3. The page sends the token to Django: `POST /accounts/google/` with `{"credential": "…"}`.
4. Django checks it with Google's `google-auth` library: signature (Google's public keys), audience
   (must be our client ID), issuer (accounts.google.com), expiry, and that the email is verified.
   Nothing the browser says about the user is trusted on its own.
5. Django finds or creates the user and returns the app's usual JWT pair (`access` + `refresh`),
   exactly like email/password sign-in. The page stores them, so a refresh keeps you signed in.
6. Log out revokes the refresh token on the server (`POST /accounts/logout/`).

No client secret is used or needed for this flow.

### Which account a Google sign-in opens

- Google account already connected (matched by Google's permanent user id, not the email) → that account.
- No account with that email → a new account (no password), connected to this Google account.
- An account that only ever used Google → connected and opened.
- **A password account with the same email → not opened.** Anyone can register a password account
  with someone else's email, so opening it from a Google sign-in could hand over an account. Instead
  the dialog says "sign in with your password once"; after that password sign-in the page calls
  `POST /accounts/google/link/` (authenticated, same email only) and Google works from then on.

## Setup (Google Cloud Console)

1. https://console.cloud.google.com/apis/credentials → your OAuth client ID (Web application).
2. **Authorized JavaScript origins**: `https://neurals-mauve.vercel.app`, `http://localhost:3000`,
   `http://localhost`. No redirect URI is needed.
3. OAuth consent screen: while it's in "Testing", only listed test users can sign in. Publish it
   to let anyone in.

The client ID lives in `backend/google_client_id.txt` (it is public, not a secret). Django reads
`GOOGLE_CLIENT_ID` first if you set it.

## The live site needs a backend

Vercel only hosts the web app. `/accounts/*`, `/api/v2/*` and `/media/*` are forwarded to
`NEXT_PUBLIC_DJANGO_URL`; if that isn't set, Vercel forwards to 127.0.0.1 and every sign-in
(Google and password) fails with 404. See `docs/DEPLOY_BACKEND.md`.
