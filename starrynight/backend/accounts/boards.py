"""One sign-in for the studio and shared boards (ARCHITECTURE_SPEC D2).

Boards keep their data in Supabase, whose access rules need a Supabase user. For someone signed in to the
studio, this gets or creates that user and returns a one-time token that the browser trades for a session.
"""
import logging

import requests
from django.conf import settings
from rest_framework.decorators import api_view, authentication_classes, permission_classes, throttle_classes
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework_simplejwt.authentication import JWTAuthentication

from api_v2.errors import error_response

from .models import BoardIdentity
from .throttles import BoardSessionThrottle

logger = logging.getLogger(__name__)


def _admin(path, body):
    key = settings.SUPABASE_SERVICE_ROLE_KEY
    return requests.post(
        f"{settings.SUPABASE_URL}/auth/v1/admin/{path}",
        json=body,
        headers={"apikey": key, "Authorization": f"Bearer {key}"},
        timeout=10,
    )


def display_name(user) -> str:
    full = f"{user.first_name} {user.last_name}".strip()
    return (full or user.username.split("@")[0])[:60]


@api_view(["POST"])
@authentication_classes([JWTAuthentication])
@permission_classes([IsAuthenticated])
@throttle_classes([BoardSessionThrottle])
def board_session_view(request):
    if not (settings.SUPABASE_URL and settings.SUPABASE_SERVICE_ROLE_KEY):
        return error_response(503, "boards_not_configured", "Shared boards aren't set up on this server yet.")
    identity, _ = BoardIdentity.objects.get_or_create(user=request.user)
    # An address nobody receives mail at. It is only a name for the account, and is never shown.
    email = f"{identity.key}@{settings.BOARD_ACCOUNT_DOMAIN}"
    try:
        if not identity.created:
            made = _admin("users", {"email": email, "email_confirm": True, "user_metadata": {"display_name": display_name(request.user)}})
            already = made.status_code == 422 and "email_exists" in made.text  # an earlier try stopped half way
            if not made.ok and not already:
                raise requests.HTTPError(f"create user: HTTP {made.status_code}")
            identity.created = True
            identity.save(update_fields=["created"])
        link = _admin("generate_link", {"type": "magiclink", "email": email})
        link.raise_for_status()
        data = link.json()
        token, kind = data["hashed_token"], data["verification_type"]
    except (requests.RequestException, KeyError, ValueError):
        logger.exception("Could not open a board session")
        return error_response(502, "boards_unavailable", "The board service didn't answer. Try again in a moment.")
    response = Response({"token_hash": token, "type": kind})
    response["Cache-Control"] = "no-store"
    return response
