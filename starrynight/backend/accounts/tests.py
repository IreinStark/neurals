from django.contrib.auth.models import User
from django.core.cache import cache
from django.test import SimpleTestCase, TestCase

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
