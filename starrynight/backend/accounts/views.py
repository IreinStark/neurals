import json
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import urlopen

from django.conf import settings
from django.db.models import Q

from .serializers import (
    RegisterSerializer,
    ChangePasswordSerializer,
    UpdateUserSerializer,
    CustomJWTSerializer
)
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.decorators import api_view, authentication_classes, permission_classes
from rest_framework import generics
from django.contrib.auth.models import User
from django.contrib.auth.tokens import default_token_generator
from django.utils.http import urlsafe_base64_encode, urlsafe_base64_decode
from django.utils.encoding import force_bytes, force_str
from rest_framework.views import APIView
from rest_framework_simplejwt.tokens import RefreshToken
from rest_framework.response import Response
from rest_framework import status
from rest_framework_simplejwt.token_blacklist.models import (
    BlacklistedToken,
    OutstandingToken,
)
from rest_framework_simplejwt.views import TokenObtainPairView


class LoginView(TokenObtainPairView):
    queryset = User.objects.all()
    permission_classes = (AllowAny,)
    serializer_class = CustomJWTSerializer


def verify_google_credential(credential):
    """Claims of a Google ID token, checked by Google itself. None if Google rejects it."""
    url = "https://oauth2.googleapis.com/tokeninfo?" + urlencode({"id_token": credential})
    try:
        with urlopen(url, timeout=10) as res:
            return json.load(res)
    except HTTPError:
        return None


@api_view(["GET", "POST"])
@authentication_classes([])
@permission_classes([AllowAny])
def google_login_view(request):
    client_id = settings.GOOGLE_CLIENT_ID
    if request.method == "GET":
        return Response({"client_id": client_id})
    if not client_id:
        return Response({"error": "Google sign-in isn't configured on this server."}, status=503)

    credential = request.data.get("credential")
    if not credential:
        return Response({"error": "Missing Google credential."}, status=400)
    try:
        claims = verify_google_credential(str(credential))
    except (URLError, OSError, ValueError):
        return Response({"error": "Couldn't reach Google. Try again."}, status=502)

    if (
        not claims
        or claims.get("aud") != client_id
        or claims.get("iss") not in ("accounts.google.com", "https://accounts.google.com")
        or str(claims.get("email_verified")).lower() != "true"
        or not claims.get("email")
    ):
        return Response({"error": "Google sign-in was rejected."}, status=401)

    email = claims["email"].strip().lower()
    user = User.objects.filter(Q(email__iexact=email) | Q(username__iexact=email)).order_by("id").first()
    if user is None:
        user = User(
            username=email[:150],
            email=email,
            first_name=claims.get("given_name", "")[:150],
            last_name=claims.get("family_name", "")[:150],
        )
        user.set_unusable_password()
        user.save()
    if not user.is_active:
        return Response({"error": "This account is disabled."}, status=403)

    refresh = RefreshToken.for_user(user)
    return Response({"access": str(refresh.access_token), "refresh": str(refresh), "email": email})


class RegisterView(generics.CreateAPIView):
    queryset = User.objects.all()
    permission_classes = (AllowAny,)
    serializer_class = RegisterSerializer


class ChangePasswordView(generics.UpdateAPIView):
    queryset = User.objects.all()
    permission_classes = (IsAuthenticated,)
    serializer_class = ChangePasswordSerializer


class UpdateProfileView(generics.UpdateAPIView):
    queryset = User.objects.all()
    permission_classes = (IsAuthenticated,)
    serializer_class = UpdateUserSerializer


class LogoutView(APIView):
    permission_classes = (IsAuthenticated,)

    def post(self, request):
        try:
            refresh_token = request.data["refresh_token"]
            token = RefreshToken(refresh_token)
            token.blacklist()

            return Response(status=status.HTTP_205_RESET_CONTENT)
        except Exception:
            return Response(status=status.HTTP_400_BAD_REQUEST)


class LogoutAllView(APIView):
    permission_classes = (IsAuthenticated,)

    def post(self, request):
        tokens = OutstandingToken.objects.filter(user_id=request.user.id)
        for token in tokens:
            t, _ = BlacklistedToken.objects.get_or_create(token=token)

        return Response(status=status.HTTP_205_RESET_CONTENT)


@api_view(["POST"])
@authentication_classes([])
@permission_classes([AllowAny])
def forgot_password_view(request):
    email = request.data.get("email", "").strip().lower()
    if not email:
        return Response({"error": "Email is required."}, status=400)

    try:
        user = User.objects.get(email__iexact=email)
    except User.DoesNotExist:
        # Don't reveal whether the email exists
        return Response({"message": "If that email is registered you will receive a reset link."})

    token = default_token_generator.make_token(user)
    uid = urlsafe_base64_encode(force_bytes(user.pk))

    return Response({
        "message": "Reset link generated.",
        "uid": uid,
        "token": token,
    })


@api_view(["POST"])
@authentication_classes([])
@permission_classes([AllowAny])
def reset_password_view(request):
    uid = request.data.get("uid", "")
    token = request.data.get("token", "")
    new_password = request.data.get("password", "")

    if not uid or not token or not new_password:
        return Response({"error": "Missing required fields."}, status=400)

    if len(new_password) < 6:
        return Response({"error": "Password must be at least 6 characters."}, status=400)

    try:
        user_pk = force_str(urlsafe_base64_decode(uid))
        user = User.objects.get(pk=user_pk)
    except (TypeError, ValueError, OverflowError, User.DoesNotExist):
        return Response({"error": "Invalid reset link."}, status=400)

    if not default_token_generator.check_token(user, token):
        return Response({"error": "This reset link has expired or already been used."}, status=400)

    user.set_password(new_password)
    user.save()
    return Response({"message": "Password updated. You can now log in."})
