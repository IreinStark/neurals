from django.conf import settings
from django.db import models


class GoogleIdentity(models.Model):
    """A Google account connected to a user. `sub` is Google's permanent id (emails can change hands)."""

    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="google")
    sub = models.CharField(max_length=64, unique=True)
    created_at = models.DateTimeField(auto_now_add=True)
