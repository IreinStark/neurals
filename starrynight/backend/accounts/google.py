"""Sign in with Google: verify the ID token with Google's library, then issue this app's JWTs."""
from django.conf import settings
from django.contrib.auth.models import User
from django.db import IntegrityError, transaction
from django.db.models import Q
from google.auth import exceptions as google_errors
from google.auth.transport import requests as google_requests
from google.oauth2 import id_token
from rest_framework.decorators import api_view, authentication_classes, permission_classes, throttle_classes
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework_simplejwt.authentication import JWTAuthentication
from rest_framework_simplejwt.tokens import RefreshToken

from .models import GoogleIdentity
from .throttles import AuthThrottle


def verify_google_credential(credential, client_id):
    """Checks signature, audience, issuer and expiry. Raises ValueError if any of them fail."""
    return id_token.verify_oauth2_token(credential, google_requests.Request(), client_id, clock_skew_in_seconds=10)


def _error(status, message, code=None):
    return Response({"error": message, **({"code": code} if code else {})}, status=status)


def _verified_claims(request):
    """(claims, None) for a good token, else (None, error response)."""
    client_id = settings.GOOGLE_CLIENT_ID
    if not client_id:
        return None, _error(503, "Google sign-in isn't configured on this server.")
    credential = request.data.get("credential")
    if not credential:
        return None, _error(400, "Missing Google credential.")
    try:
        claims = verify_google_credential(str(credential), client_id)
    except google_errors.TransportError:
        return None, _error(502, "Couldn't reach Google. Try again.")
    except (ValueError, google_errors.GoogleAuthError):
        return None, _error(401, "Google sign-in was rejected. Please try again.")
    if claims.get("email_verified") not in (True, "true") or not claims.get("email") or not claims.get("sub"):
        return None, _error(401, "Your Google account has no verified email.")
    return claims, None


@api_view(["GET", "POST"])
@authentication_classes([])
@permission_classes([AllowAny])
@throttle_classes([AuthThrottle])
def google_login_view(request):
    if request.method == "GET":
        return Response({"client_id": settings.GOOGLE_CLIENT_ID})
    claims, error = _verified_claims(request)
    if error:
        return error
    email, sub = claims["email"].strip().lower(), str(claims["sub"])

    identity = GoogleIdentity.objects.select_related("user").filter(sub=sub).first()
    user = identity.user if identity else None
    if user is None:
        user = User.objects.filter(Q(email__iexact=email) | Q(username__iexact=email)).order_by("id").first()
        # Registration doesn't prove who owns an email, so never hand a password account to a
        # Google login: its owner signs in with the password once, which links the two.
        if user and user.has_usable_password():
            return _error(
                409,
                "This email already has a password account. Sign in with your password once to connect Google.",
                "password_account",
            )
        try:
            with transaction.atomic():
                if user is None:
                    user = User(
                        username=email[:150],
                        email=email,
                        first_name=claims.get("given_name", "")[:150],
                        last_name=claims.get("family_name", "")[:150],
                    )
                    user.set_unusable_password()
                    user.save()
                GoogleIdentity.objects.create(user=user, sub=sub)
        except IntegrityError:
            return _error(409, "That account is already connected to a different Google login.")
    if not user.is_active:
        return _error(403, "This account is disabled.")

    refresh = RefreshToken.for_user(user)
    return Response({"access": str(refresh.access_token), "refresh": str(refresh), "email": email})


@api_view(["POST"])
@authentication_classes([JWTAuthentication])
@permission_classes([IsAuthenticated])
@throttle_classes([AuthThrottle])
def google_link_view(request):
    """Connect Google to the account that is signed in (same verified email only)."""
    claims, error = _verified_claims(request)
    if error:
        return error
    user, email = request.user, claims["email"].strip().lower()
    if email not in (user.email.lower(), user.username.lower()):
        return _error(403, "That Google account uses a different email address.")
    try:
        with transaction.atomic():
            GoogleIdentity.objects.get_or_create(user=user, defaults={"sub": str(claims["sub"])})
    except IntegrityError:
        return _error(409, "That Google account is already connected elsewhere.")
    return Response({"linked": True})
