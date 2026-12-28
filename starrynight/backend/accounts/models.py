import uuid

from django.conf import settings
from django.db import models


class GoogleIdentity(models.Model):
    """A Google account connected to a user. `sub` is Google's permanent id (emails can change hands)."""

    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="google")
    sub = models.CharField(max_length=64, unique=True)
    created_at = models.DateTimeField(auto_now_add=True)


class BoardIdentity(models.Model):
    """The Supabase account that a studio user has on shared boards.

    Tied to a random key, not to the email: registration doesn't prove who owns an email, so matching by
    address could hand someone else's boards to whoever typed it.
    """

    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="board_identity")
    key = models.UUIDField(default=uuid.uuid4, unique=True, editable=False)
    created = models.BooleanField(default=False)
