from hashlib import sha256

from rest_framework.throttling import AnonRateThrottle, SimpleRateThrottle, UserRateThrottle


class AuthThrottle(AnonRateThrottle):
    """Slows password guessing and reset-mail spam (per client address)."""

    scope = "auth"

    def get_cache_key(self, request, view):
        if request.method == "GET":
            return None
        return self.cache_format % {"scope": self.scope, "ident": self.get_ident(request)}


class AccountThrottle(SimpleRateThrottle):
    """Limits tries per account. Unlike the address, a guesser can't change this by editing a header."""

    scope = "account"

    def get_cache_key(self, request, view):
        name = str(request.data.get("username") or request.data.get("email") or "").strip().lower()
        if not name:
            return None
        return self.cache_format % {"scope": self.scope, "ident": sha256(name.encode()).hexdigest()}


class BoardSessionThrottle(UserRateThrottle):
    """Each call makes a sign-in token at Supabase; opening a board needs one an hour at most."""

    scope = "board_session"
