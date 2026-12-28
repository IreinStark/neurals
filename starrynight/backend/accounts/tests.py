from unittest import mock

from django.contrib.auth.models import User
from django.core.cache import cache
from django.test import SimpleTestCase, TestCase, override_settings
from rest_framework_simplejwt.tokens import AccessToken

from accounts.models import BoardIdentity
from accounts.throttles import AccountThrottle


class GuessingLimitTests(TestCase):
    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        User.objects.create_user("ada@example.com", "ada@example.com", "right-horse-1")

    def attempt(self, name, password, address):
        return self.client.post("/accounts/login/", {"username": name, "password": password},
                                content_type="application/json", HTTP_X_FORWARDED_FOR=address)

    def test_changing_address_does_not_reset_the_limit(self):
        limit = AccountThrottle().num_requests
        for i in range(limit):
            self.assertEqual(self.attempt("ada@example.com", f"guess{i}", f"10.0.0.{i}").status_code, 401)
        self.assertEqual(self.attempt(" ADA@example.com", "guess", "10.9.9.9").status_code, 429)

    def test_other_accounts_are_not_affected(self):
        User.objects.create_user("bo@example.com", "bo@example.com", "right-horse-2")
        for i in range(AccountThrottle().num_requests + 1):
            self.attempt("ada@example.com", "guess", f"10.0.1.{i}")
        self.assertEqual(self.attempt("bo@example.com", "right-horse-2", "10.0.2.1").status_code, 200)


class PublicHostTests(SimpleTestCase):
    """What a hosted (non-debug) copy exposes. Runs in a fresh process because settings are read once."""

    def test_admin_and_api_pages_are_off(self):
        import os
        import subprocess
        import sys

        from django.conf import settings

        code = (
            "import django; django.setup()\n"
            "from django.conf import settings\n"
            "from django.urls import resolve, Resolver404\n"
            "try: resolve('/admin/'); print('admin on')\n"
            "except Resolver404: print('admin off')\n"
            "print(settings.REST_FRAMEWORK['DEFAULT_RENDERER_CLASSES'], settings.SECURE_HSTS_SECONDS > 0)"
        )
        env = {k: v for k, v in os.environ.items() if k not in ("DATABASE_URL", "ENABLE_ADMIN")}
        env.update(DJANGO_SETTINGS_MODULE="writer_backend.settings", DJANGO_DEBUG="false", ENABLE_ML="false",
                   DJANGO_SECRET_KEY="test-only", CACHE_BACKEND="locmem")
        out = subprocess.run([sys.executable, "-c", code], cwd=settings.BASE_DIR, env=env, capture_output=True, text=True)
        self.assertIn("admin off", out.stdout, out.stderr)
        self.assertIn("['rest_framework.renderers.JSONRenderer'] True", out.stdout)


def reply(status=200, body=None):
    r = mock.Mock(status_code=status, ok=status < 400, text=str(body or ""))
    r.json.return_value = body or {}
    r.raise_for_status.side_effect = None if status < 400 else __import__("requests").HTTPError(str(status))
    return r


LINK = {"hashed_token": "one-time", "verification_type": "magiclink", "action_link": "https://secret"}


@override_settings(SUPABASE_URL="https://db.example", SUPABASE_SERVICE_ROLE_KEY="service", BOARD_ACCOUNT_DOMAIN="boards.example")
class BoardSessionTests(TestCase):
    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        self.user = User.objects.create_user("ada@example.com", "ada@example.com", "right-horse-1", first_name="Ada")

    def ask(self, user=None):
        headers = {"HTTP_AUTHORIZATION": f"Bearer {AccessToken.for_user(user)}"} if user else {}
        return self.client.post("/accounts/board-session/", **headers)

    def test_needs_a_studio_login(self):
        with mock.patch("accounts.boards.requests.post") as post:
            self.assertEqual(self.ask().status_code, 401)
        post.assert_not_called()

    def test_first_visit_creates_the_account_and_later_ones_reuse_it(self):
        with mock.patch("accounts.boards.requests.post", side_effect=[reply(200, {"id": "x"}), reply(200, LINK), reply(200, LINK)]) as post:
            first, second = self.ask(self.user), self.ask(self.user)
        self.assertEqual(first.json(), {"token_hash": "one-time", "type": "magiclink"})  # nothing else leaves the server
        self.assertEqual(second.status_code, 200)
        self.assertEqual([c.args[0].rsplit("/", 1)[1] for c in post.call_args_list], ["users", "generate_link", "generate_link"])
        self.assertEqual(post.call_args_list[0].kwargs["json"]["user_metadata"], {"display_name": "Ada"})
        self.assertEqual(len({c.kwargs["json"]["email"] for c in post.call_args_list}), 1)

    def test_the_account_does_not_depend_on_the_email(self):
        with mock.patch("accounts.boards.requests.post", side_effect=lambda *a, **k: reply(200, LINK)) as post:
            self.ask(self.user)
            self.user.delete()
            again = User.objects.create_user("ada@example.com", "ada@example.com", "someone-else-1")
            self.ask(again)
        emails = [c.kwargs["json"]["email"] for c in post.call_args_list]
        self.assertNotIn("ada", "".join(emails))
        self.assertNotEqual(emails[0], emails[-1])

    def test_recovers_after_a_half_finished_first_try(self):
        with mock.patch("accounts.boards.requests.post", side_effect=[reply(200, {}), reply(500)]):
            self.assertEqual(self.ask(self.user).status_code, 502)
        BoardIdentity.objects.update(created=False)
        with mock.patch("accounts.boards.requests.post", side_effect=[reply(422, {"error_code": "email_exists"}), reply(200, LINK)]):
            self.assertEqual(self.ask(self.user).status_code, 200)

    @override_settings(SUPABASE_SERVICE_ROLE_KEY="")
    def test_says_when_boards_are_not_set_up(self):
        self.assertEqual(self.ask(self.user).json()["error"]["code"], "boards_not_configured")
