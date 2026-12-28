import logging

from django.conf import settings
from django.core.mail import send_mail
from django.contrib.auth.password_validation import validate_password
from django.core.exceptions import ValidationError

from .serializers import (
    RegisterSerializer,
    ChangePasswordSerializer,
    UpdateUserSerializer,
    CustomJWTSerializer
)
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.decorators import api_view, authentication_classes, permission_classes, throttle_classes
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
from rest_framework_simplejwt.exceptions import TokenError

from .throttles import AccountThrottle, AuthThrottle

logger = logging.getLogger(__name__)


class LoginView(TokenObtainPairView):
    queryset = User.objects.all()
    permission_classes = (AllowAny,)
    serializer_class = CustomJWTSerializer
    throttle_classes = (AuthThrottle, AccountThrottle)


class RegisterView(generics.CreateAPIView):
    queryset = User.objects.all()
    permission_classes = (AllowAny,)
    serializer_class = RegisterSerializer
    throttle_classes = (AuthThrottle,)


class ChangePasswordView(generics.UpdateAPIView):
    queryset = User.objects.all()
    permission_classes = (IsAuthenticated,)
    serializer_class = ChangePasswordSerializer


class UpdateProfileView(generics.UpdateAPIView):
    queryset = User.objects.all()
    permission_classes = (IsAuthenticated,)
    serializer_class = UpdateUserSerializer


class LogoutView(APIView):
    """Revokes a refresh token. Holding the token is the proof, so an expired access token is fine."""

    authentication_classes = ()
    permission_classes = (AllowAny,)

    def post(self, request):
        try:
            RefreshToken(request.data["refresh_token"]).blacklist()
        except (KeyError, TypeError, TokenError):
            return Response(status=status.HTTP_400_BAD_REQUEST)
        return Response(status=status.HTTP_205_RESET_CONTENT)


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
@throttle_classes([AuthThrottle, AccountThrottle])
def forgot_password_view(request):
    email = str(request.data.get("email", "")).strip().lower()
    if not email:
        return Response({"error": "Email is required."}, status=400)

    # The reset link goes to the mailbox only, and the reply never says whether the account exists.
    for user in User.objects.filter(email__iexact=email, is_active=True):
        uid = urlsafe_base64_encode(force_bytes(user.pk))
        link = f"{settings.FRONTEND_URL}/#/reset?uid={uid}&token={default_token_generator.make_token(user)}"
        try:
            send_mail("Reset your Neural Style password",
                      f"Open this link to choose a new password:\n\n{link}\n\nIgnore this if you didn't ask for it.",
                      None, [user.email])
        except Exception:
            logger.exception("Could not send the password reset email")
    return Response({"message": "If that email is registered you will receive a reset link."})


@api_view(["POST"])
@authentication_classes([])
@permission_classes([AllowAny])
@throttle_classes([AuthThrottle])
def reset_password_view(request):
    uid = request.data.get("uid", "")
    token = request.data.get("token", "")
    new_password = request.data.get("password", "")

    if not uid or not token or not new_password:
        return Response({"error": "Missing required fields."}, status=400)

    try:
        user_pk = force_str(urlsafe_base64_decode(uid))
        user = User.objects.get(pk=user_pk)
    except (TypeError, ValueError, OverflowError, User.DoesNotExist):
        return Response({"error": "Invalid reset link."}, status=400)

    if not default_token_generator.check_token(user, token):
        return Response({"error": "This reset link has expired or already been used."}, status=400)
    try:
        validate_password(new_password, user)
    except ValidationError as exc:
        return Response({"error": " ".join(exc.messages)}, status=400)

    user.set_password(new_password)
    user.save()
    # sign out every existing session of this account
    for outstanding in OutstandingToken.objects.filter(user=user):
        BlacklistedToken.objects.get_or_create(token=outstanding)
    return Response({"message": "Password updated. You can now log in."})
