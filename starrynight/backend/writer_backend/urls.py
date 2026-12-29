from django.conf import settings
from django.conf.urls import include
from django.contrib import admin
from django.urls import path, re_path
from django.views.static import serve

from api_v2.gallery_views import share_page

urlpatterns = [
    path("accounts/", include("accounts.urls")),
    path("api/v2/", include("api_v2.urls")),
    path("s/<str:token>/", share_page, name="share-page"),
]

if settings.ENABLE_ADMIN:
    urlpatterns.append(path("admin/", admin.site.urls))

if settings.ENABLE_ML:
    urlpatterns.append(path("style_transfer/", include("style_transfer.urls")))

# Saved works on local disk (with MEDIA_STORAGE=s3 their URLs point at the bucket instead).
# Uploads only ever get image/video extensions, and responses are sent with nosniff.
urlpatterns.append(re_path(r"^media/(?P<path>.*)$", serve, {"document_root": settings.MEDIA_ROOT}))
