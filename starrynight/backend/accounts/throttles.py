from rest_framework.throttling import AnonRateThrottle


class AuthThrottle(AnonRateThrottle):
    """Slows password guessing and reset-mail spam (per client address)."""

    scope = "auth"

    def get_cache_key(self, request, view):
        if request.method == "GET":
            return None
        return self.cache_format % {"scope": self.scope, "ident": self.get_ident(request)}
