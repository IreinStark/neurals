"""Google sign-in (accounts/google/). Google itself is mocked."""
from unittest.mock import patch

from django.contrib.auth.models import User
from django.test import TestCase, override_settings

CLIENT_ID = "test-client.apps.googleusercontent.com"
CLAIMS = {
    "aud": CLIENT_ID,
    "iss": "https://accounts.google.com",
    "email": "Ada@Example.com",
    "email_verified": "true",
    "given_name": "Ada",
}


@override_settings(GOOGLE_CLIENT_ID=CLIENT_ID)
class GoogleLoginTests(TestCase):
    def post(self, claims):
        with patch("accounts.views.verify_google_credential", return_value=claims):
            return self.client.post("/accounts/google/", {"credential": "x"}, content_type="application/json")

    def test_tells_the_page_which_client_to_use(self):
        self.assertEqual(self.client.get("/accounts/google/").json(), {"client_id": CLIENT_ID})

    def test_creates_one_account_and_issues_tokens(self):
        first, second = self.post(CLAIMS), self.post(CLAIMS)
        self.assertEqual((first.status_code, second.status_code), (200, 200))
        self.assertEqual(first.json()["email"], "ada@example.com")
        self.assertTrue(first.json()["access"] and first.json()["refresh"])
        self.assertEqual(User.objects.count(), 1)
        self.assertFalse(User.objects.get().has_usable_password())

    def test_uses_the_existing_account_with_that_email(self):
        User.objects.create_user("ada", "ada@example.com", "Starry-Night-2026")
        self.assertEqual(self.post(CLAIMS).status_code, 200)
        self.assertEqual(User.objects.count(), 1)

    def test_rejects_bad_tokens(self):
        for claims in (None, {**CLAIMS, "aud": "another-app"}, {**CLAIMS, "iss": "evil"}, {**CLAIMS, "email_verified": "false"}):
            self.assertEqual(self.post(claims).status_code, 401)
        self.assertEqual(User.objects.count(), 0)

    @override_settings(GOOGLE_CLIENT_ID="")
    def test_off_until_configured(self):
        self.assertEqual(self.post(CLAIMS).status_code, 503)
