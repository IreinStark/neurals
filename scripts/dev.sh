#!/usr/bin/env bash
# Start the whole StarryNight stack with one command:
#   Django (8000) + PartyKit sync server (1999) + Next.js studio (3000)
#
#   ./scripts/dev.sh            start everything and open the studio in your browser
#   ./scripts/dev.sh --no-open  start everything, don't open a browser
#
# All three reload on their own when you edit code (Django's autoreloader, partykit dev,
# Next dev — including next.config.ts). Ctrl+C stops all of them.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SN="$ROOT/starrynight"
OPEN_BROWSER=1
[[ "${1:-}" == "--no-open" ]] && OPEN_BROWSER=0

# Prefer the project venv; fall back to whatever python3 is on PATH.
PY="$SN/.venv/bin/python"
[[ -x "$PY" ]] || PY="$(command -v python3)"

# Silence macOS system Python's harmless urllib3/LibreSSL warning.
export PYTHONWARNINGS="ignore:urllib3 v2 only supports OpenSSL"
export PYTHONUNBUFFERED=1  # show Django's output as it happens
export CACHE_BACKEND="${CACHE_BACKEND:-locmem}"
export WEBCAM_VIDEO_TASK_MODE="${WEBCAM_VIDEO_TASK_MODE:-thread}"

port_busy() { lsof -ti "tcp:$1" -sTCP:LISTEN >/dev/null 2>&1; }
for p in 8000 1999 3000; do
  if port_busy "$p"; then
    echo "Port $p is already in use (an old server still running?). Stop it, or run: kill \$(lsof -ti tcp:$p)"
    exit 1
  fi
done

# Install when node_modules is missing or package.json / package-lock.json changed since the last install
# (e.g. after a git pull that added a dependency).
for dir in party web; do
  d="$SN/$dir"
  if [[ ! -d "$d/node_modules" || "$d/package.json" -nt "$d/node_modules/.package-lock.json" || "$d/package-lock.json" -nt "$d/node_modules/.package-lock.json" ]]; then
    echo "Installing $dir dependencies…"
    (cd "$d" && npm install --no-audit --no-fund)
  fi
done

echo "Applying database migrations…"
(cd "$SN/backend" && "$PY" manage.py migrate -v0)

# Stop every child process when this script exits (Ctrl+C included).
cleanup() {
  trap - EXIT INT TERM
  echo; echo "Stopping StarryNight…"
  kill 0 2>/dev/null || true
}
trap cleanup EXIT INT TERM

# Run a service with a coloured [name] prefix on each output line.
run() {
  local name="$1" color="$2" dir="$3"; shift 3
  local prefix; prefix="$(printf '\033[%sm[%s]\033[0m' "$color" "$name")"
  (
    trap - EXIT INT TERM
    cd "$dir" && "$@" 2>&1 | while IFS= read -r line; do printf '%s %s\n' "$prefix" "$line"; done
  ) &
}

run django 33 "$SN/backend" "$PY" manage.py runserver 127.0.0.1:8000
run party  35 "$SN/party"   npm run dev
run web    36 "$SN/web"     npm run dev

# Wait for the studio and Django to answer, then announce (and optionally open) it.
(
  trap - EXIT INT TERM
  for _ in $(seq 1 120); do
    if curl -fs -o /dev/null http://127.0.0.1:3000/ && curl -fs -o /dev/null http://127.0.0.1:8000/api/v2/health/; then
      printf '\n\033[32m✓ StarryNight is up → http://localhost:3000\033[0m  (Ctrl+C to stop everything)\n\n'
      if [[ "$OPEN_BROWSER" == 1 ]] && command -v open >/dev/null; then open http://localhost:3000; fi
      exit 0
    fi
    sleep 1
  done
  printf '\n\033[31m✗ Services did not come up within 2 minutes — check the [django]/[web] lines above.\033[0m\n'
) &

wait
