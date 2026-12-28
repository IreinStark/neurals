# Django for accounts, Google sign-in and the gallery. Build from this folder (starrynight/).
FROM python:3.11-slim
WORKDIR /app
COPY requirements-web.txt .
RUN pip install --no-cache-dir -r requirements-web.txt
COPY backend ./backend
WORKDIR /app/backend
ENV ENABLE_ML=false DJANGO_DEBUG=false CACHE_BACKEND=locmem PYTHONUNBUFFERED=1
CMD ["sh", "-c", "python manage.py migrate --noinput && daphne -b 0.0.0.0 -p ${PORT:-8000} writer_backend.asgi:application"]
