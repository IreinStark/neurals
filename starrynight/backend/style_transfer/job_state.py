import json
import os
import tempfile
from pathlib import Path
from typing import Any, Dict, Optional

from django.conf import settings
from django.core.cache import cache

JOB_TTL_SECONDS = 3600


def _job_key(job_id: str) -> str:
    return f"job_{job_id}"


def _job_dir() -> Path:
    root = Path(getattr(settings, "BASE_DIR", Path.cwd()))
    return root / ".webcam_jobs"


def _job_file(job_id: str) -> Path:
    return _job_dir() / f"{job_id}.json"


def _read_file_state(job_id: str) -> Optional[Dict[str, Any]]:
    path = _job_file(job_id)
    if not path.exists():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError, TypeError, ValueError):
        return None


def _write_file_state(job_id: str, payload: Dict[str, Any]) -> None:
    directory = _job_dir()
    directory.mkdir(parents=True, exist_ok=True)

    with tempfile.NamedTemporaryFile(
        "w",
        encoding="utf-8",
        dir=directory,
        prefix=f"{job_id}.",
        suffix=".tmp",
        delete=False,
    ) as temp_file:
        json.dump(payload, temp_file)
        temp_path = Path(temp_file.name)

    os.replace(temp_path, _job_file(job_id))


def get_job_state(job_id: str) -> Optional[Dict[str, Any]]:
    try:
        cached = cache.get(_job_key(job_id))
        if cached:
            return cached
    except Exception:
        pass
    return _read_file_state(job_id)


def set_job_state(job_id: str, payload: Dict[str, Any]) -> None:
    try:
        cache.set(_job_key(job_id), payload, timeout=JOB_TTL_SECONDS)
    except Exception:
        pass
    _write_file_state(job_id, payload)


def update_job_state(job_id: str, **payload: Any) -> Dict[str, Any]:
    current = get_job_state(job_id) or {}
    current.update(payload)
    set_job_state(job_id, current)
    return current


def request_cancel(job_id: str) -> None:
    """A separate marker, so progress updates from the worker can never overwrite it."""
    try:
        cache.set(f"cancel_{job_id}", True, timeout=JOB_TTL_SECONDS)
    except Exception:
        pass
    _job_dir().mkdir(parents=True, exist_ok=True)
    (_job_dir() / f"{job_id}.cancel").touch()


def is_cancelled(job_id: str) -> bool:
    try:
        if cache.get(f"cancel_{job_id}"):
            return True
    except Exception:
        pass
    return (_job_dir() / f"{job_id}.cancel").exists()


def parse_duration(data):
    """The page's reading of the clip length: only a progress hint, so bad values are ignored."""
    try:
        value = float(data.get("duration") or 0)
    except (TypeError, ValueError):
        return None
    return value if 0 < value < 6 * 3600 else None


def parse_trim(data):
    """`start`/`end` in seconds from a form. Returns (start, end, error message or None)."""
    try:
        start = float(data.get("start") or 0)
        end = float(data["end"]) if data.get("end") not in (None, "") else None
    except (TypeError, ValueError):
        return 0.0, None, "start and end must be numbers of seconds."
    if start < 0 or start > 24 * 3600 or (end is not None and end <= start + 0.05):
        return 0.0, None, "Choose an end time after the start time."
    return start, end, None


VIDEO_EXTENSIONS = {"video/mp4": ".mp4", "video/webm": ".webm", "video/quicktime": ".mov", "video/x-matroska": ".mkv",
                    "video/ogg": ".ogv", "video/x-msvideo": ".avi", "video/3gpp": ".3gp", "video/mpeg": ".mpg"}


def video_extension(upload) -> str:
    """Temp files are under /media, so their extension comes from the checked type, never the filename."""
    ctype = (getattr(upload, "content_type", "") or "").split(";")[0].strip().lower()
    return VIDEO_EXTENSIONS.get(ctype, ".mp4")
