"""Sign-in security: Google, password reset, logout, uploads. Google's network calls are mocked."""
import time
from unittest.mock import patch

from django.contrib.auth.models import User
from django.core import mail
from django.core.cache import cache
from django.test import TestCase, override_settings
from google.auth import crypt, jwt

from accounts.models import GoogleIdentity
from style_transfer.apps import StyleTransferConfig

CLIENT_ID = "test-client.apps.googleusercontent.com"
CLAIMS = {"sub": "g-1", "email": "Ada@Example.com", "email_verified": True, "given_name": "Ada"}
PASSWORD = "Starry-Night-2026"


def _key_pair():
    from datetime import datetime, timedelta, timezone

    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import rsa

    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    name = x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME, "test")])
    now = datetime.now(timezone.utc)
    cert = (x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key())
            .serial_number(1).not_valid_before(now - timedelta(days=1)).not_valid_after(now + timedelta(days=1))
            .sign(key, hashes.SHA256()))
    private = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                serialization.NoEncryption())
    return private.decode(), cert.public_bytes(serialization.Encoding.PEM).decode()


class Base(TestCase):
    def setUp(self):
        cache.clear()

    def post(self, path, data, **extra):
        return self.client.post(path, data, content_type="application/json", **extra)


@override_settings(GOOGLE_CLIENT_ID=CLIENT_ID)
class TokenVerificationTests(Base):
    """Runs Google's real verifier against tokens signed with a test key."""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.private, cls.cert = _key_pair()
        cls.other_private, _ = _key_pair()

    def login(self, private=None, **changes):
        now = int(time.time())
        claims = {**CLAIMS, "aud": CLIENT_ID, "iss": "https://accounts.google.com", "iat": now, "exp": now + 600, **changes}
        token = jwt.encode(crypt.RSASigner.from_string(private or self.private, "k1"), claims).decode()
        with patch("google.oauth2.id_token._fetch_certs", return_value={"k1": self.cert}):
            return self.post("/accounts/google/", {"credential": token})

    def garbage(self):
        with patch("google.oauth2.id_token._fetch_certs", return_value={"k1": self.cert}):
            return self.post("/accounts/google/", {"credential": "nonsense"})

    def test_valid_token_signs_in(self):
        res = self.login()
        self.assertEqual(res.status_code, 200, res.content)
        self.assertTrue(res.json()["access"] and res.json()["refresh"])

    def test_bad_tokens_are_rejected(self):
        past = int(time.time()) - 3600
        for res in (self.login(iat=past - 600, exp=past), self.login(aud="another-app"), self.login(iss="https://evil.example"),
                    self.login(private=self.other_private), self.login(email_verified=False), self.garbage()):
            self.assertEqual(res.status_code, 401, res.content)
        self.assertEqual(User.objects.count(), 0)


@override_settings(GOOGLE_CLIENT_ID=CLIENT_ID)
class AccountTests(Base):
    def google(self, **changes):
        with patch("accounts.google.verify_google_credential", return_value={**CLAIMS, **changes}):
            return self.post("/accounts/google/", {"credential": "x"})

    def test_tells_the_page_which_client_to_use(self):
        self.assertEqual(self.client.get("/accounts/google/").json(), {"client_id": CLIENT_ID})

    @override_settings(GOOGLE_CLIENT_ID="")
    def test_off_until_configured(self):
        self.assertEqual(self.google().status_code, 503)

    def test_new_then_returning_user(self):
        self.assertEqual(self.google().status_code, 200)
        self.assertEqual(self.google(email="renamed@example.com").status_code, 200)  # matched by sub
        self.assertEqual(User.objects.count(), 1)
        self.assertFalse(User.objects.get().has_usable_password())

    def test_password_account_is_not_taken_over_and_can_be_linked(self):
        User.objects.create_user("ada", "ada@example.com", PASSWORD)
        refused = self.google()
        self.assertEqual((refused.status_code, refused.json()["code"]), (409, "password_account"))

        tokens = self.post("/accounts/login/", {"username": "ADA@example.com", "password": PASSWORD}).json()
        with patch("accounts.google.verify_google_credential", return_value=CLAIMS):
            linked = self.post("/accounts/google/link/", {"credential": "x"},
                               HTTP_AUTHORIZATION=f"Bearer {tokens['access']}")
        self.assertEqual(linked.status_code, 200, linked.content)
        self.assertEqual(self.google().status_code, 200)
        self.assertEqual((User.objects.count(), GoogleIdentity.objects.count()), (1, 1))

    def test_logout_revokes_the_refresh_token(self):
        refresh = self.google().json()["refresh"]
        self.assertEqual(self.post("/accounts/logout/", {"refresh_token": refresh}).status_code, 205)
        self.assertEqual(self.post("/accounts/login/refresh/", {"refresh": refresh}).status_code, 401)
        self.assertEqual(self.google().status_code, 200)

    def test_reset_link_goes_to_the_mailbox_only(self):
        User.objects.create_user("ada", "ada@example.com", PASSWORD)
        known = self.post("/accounts/forgot-password/", {"email": "ada@example.com"}).json()
        unknown = self.post("/accounts/forgot-password/", {"email": "nobody@example.com"}).json()
        self.assertEqual(known, unknown)
        self.assertNotIn("token", known)
        self.assertEqual(len(mail.outbox), 1)
        self.assertIn("/#/reset?uid=", mail.outbox[0].body)

    def test_sign_in_attempts_are_limited(self):
        codes = {self.post("/accounts/login/", {"username": "a", "password": "b"}).status_code for _ in range(40)}
        self.assertIn(429, codes)

    def test_only_shipped_models_are_loaded(self):
        for path in ("/etc/passwd", "media/gallery/1/evil.pth", "models/../../evil.pth"):
            self.assertIsNone(StyleTransferConfig.get_loaded_model(path))
