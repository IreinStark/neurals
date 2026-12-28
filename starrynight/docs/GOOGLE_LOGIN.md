# Turning on "Continue with Google"

The button is built in; Google needs to know about your app first (free, about 5 minutes).

1. Open https://console.cloud.google.com/apis/credentials and create or pick a project.
2. If asked, set up the OAuth consent screen (External; add your own email as a test user).
3. **Create credentials → OAuth client ID → Web application**.
4. Under **Authorized JavaScript origins** add `http://localhost:3000` and `http://localhost`.
   Add your real site address too when you deploy. No redirect URI is needed.
5. Copy the client ID (it ends in `.apps.googleusercontent.com`) into a new file
   `starrynight/backend/google_client_id.txt` (just that one line), or set the
   `GOOGLE_CLIENT_ID` environment variable for Django.
6. Restart Django and open http://localhost:3000 (use `localhost`, not `127.0.0.1`).

No client secret is used. Django checks each Google token with Google before signing anyone in.
A Google sign-in with the same email as an existing password account opens that account.
