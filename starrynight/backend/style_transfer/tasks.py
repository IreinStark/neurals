import os
import threading
from typing import Optional

from celery import shared_task
from django.conf import settings
from django.core.files.storage import default_storage

from .apps import StyleTransferConfig
from .fast_style.api import stlye_transfer
from .job_state import update_job_state
from .reco.style_catalog import resolve_style_model
from .temporal import TemporalStabilizer


def _update_job(job_id: str, **payload) -> None:
    update_job_state(job_id, **payload)


def _friendly_error(exc: Exception) -> str:
    message = str(exc).strip()
    lowered = message.lower()
    if "out of memory" in lowered:
        return "Processing failed: GPU out of memory."
    if "unable to open input video" in lowered:
        return "Processing failed: unsupported or corrupted video codec."
    if "unable to open output video writer" in lowered:
        return "Processing failed: could not initialize output video encoder."
    return message or "Processing failed due to an unexpected error."


# Browser-playable first: H.264 (needs an OpenCV build with an H.264 encoder, e.g. macOS),
# then VP8/VP9 WebM (available in the pip Linux wheels), then legacy fallbacks that
# browsers generally can't play.
VIDEO_WRITER_CANDIDATES = (("avc1", ".mp4"), ("VP80", ".webm"), ("VP90", ".webm"), ("mp4v", ".mp4"), ("MJPG", ".avi"))


def open_browser_playable_writer(output_abs: str, fps: float, frame_size):
    """Open the first working cv2.VideoWriter. Returns (writer, actual_output_path)."""
    import cv2

    stem = os.path.splitext(output_abs)[0]
    for fourcc_text, ext in VIDEO_WRITER_CANDIDATES:
        path = stem + ext
        candidate = cv2.VideoWriter(path, cv2.VideoWriter_fourcc(*fourcc_text), fps, frame_size)
        if candidate.isOpened():
            return candidate, path
        candidate.release()
        try:
            os.remove(path)
        except OSError:
            pass
    raise ValueError(f"Unable to open output video writer: {output_abs}")


class JobCancelled(Exception):
    """The client started a newer render, so this one stops early."""


def output_frame_size(width: int, height: int, max_side: int = 640):
    """Keep the video's own shape (portrait stays portrait), longest side `max_side`, even sizes for codecs."""
    k = min(1.0, max_side / float(max(width, height)))
    return max(2, int(round(width * k / 2)) * 2), max(2, int(round(height * k / 2)) * 2)


def _stylize_frames(
    input_abs: str,
    output_abs: str,
    stylize,
    progress_callback,
    temporal: bool = True,
    start: float = 0.0,
    end: Optional[float] = None,
    intensity: float = 1.0,
    should_stop=None,
    target_fps: float = 8.0,
    max_side: int = 640,
    duration: Optional[float] = None,
) -> str:
    """Read `input_abs` from `start` to `end` seconds, stylize sampled frames, write a browser-playable file.

    Returns the path actually written."""
    from math import ceil

    import cv2

    capture = cv2.VideoCapture(input_abs)
    if not capture.isOpened():
        capture.release()
        raise ValueError(
            "Unable to open input video. Use a browser-recorded WebM/MP4 file with supported codecs."
        )

    fps = capture.get(cv2.CAP_PROP_FPS)
    if not fps or fps <= 0 or fps > 240:
        fps = 24.0
    # Browser recordings (MediaRecorder WebM) report a missing or nonsense frame count, so it is
    # only a progress estimate: reading always goes to the real end of the file.
    total_frames = int(capture.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
    if total_frames <= 0 or total_frames > fps * 6 * 3600:
        total_frames = int(round(duration * fps)) if duration else 0
    first = max(0, int(round((start or 0) * fps)))
    last = int(round(end * fps)) if end else None
    span = ((last or total_frames) - first) if (last or total_frames) else 0

    sample_stride = max(1, int(ceil(float(fps) / target_fps))) if fps > target_fps else 1
    output_fps = max(1.0, float(fps) / sample_stride)
    stabilizer = TemporalStabilizer() if temporal else None
    blend = max(0.0, min(1.0, float(intensity)))

    writer = None
    frame_size = None
    index = -1
    try:
        while True:
            if index + 1 < first:
                if not capture.grab():  # skip to the trim start without decoding
                    break
                index += 1
                continue
            ok, frame_bgr = capture.read()
            if not ok:
                break
            index += 1
            if last is not None and index >= last:
                break
            done = index - first + 1
            if should_stop is not None and done % 8 == 1 and should_stop():
                raise JobCancelled()
            if sample_stride > 1 and (index - first) % sample_stride != 0:
                progress_callback(done, span)
                continue
            if writer is None:
                frame_size = output_frame_size(frame_bgr.shape[1], frame_bgr.shape[0], max_side)
                writer, output_abs = open_browser_playable_writer(output_abs, output_fps, frame_size)
            resized = cv2.resize(frame_bgr, frame_size, interpolation=cv2.INTER_AREA)
            styled = stylize(resized).clip(0, 255).astype("uint8")
            if blend < 1.0:
                styled = cv2.addWeighted(styled, blend, resized, 1.0 - blend, 0)
            if stabilizer is not None:
                styled = stabilizer.step(resized, styled)
            writer.write(styled)
            progress_callback(done, span)
    finally:
        capture.release()
        if writer is not None:
            writer.release()
    if writer is None:
        raise ValueError("That part of the video has no frames. Choose a longer clip.")
    return output_abs


def _process_webcam_video_fast(
    input_abs: str,
    output_abs: str,
    model_path: str,
    progress_callback,
    temporal: bool = True,
    start: float = 0.0,
    end: Optional[float] = None,
    intensity: float = 1.0,
    should_stop=None,
    duration: Optional[float] = None,
) -> str:
    """Stylize with the fast TransformerNet path. Returns the path actually written."""
    model = StyleTransferConfig.get_loaded_model(model_path)
    if model is None:
        raise ValueError("That style model isn't available on this server.")
    return _stylize_frames(
        input_abs, output_abs, lambda frame: stlye_transfer(model=model, content=frame), progress_callback,
        temporal=temporal, start=start, end=end, intensity=intensity, should_stop=should_stop, duration=duration,
    )


# One render at a time per server process: parallel renders on one CPU make every one of them crawl.
# Waiting jobs stay "queued"; a job cancelled while waiting never starts.
_RENDER_LOCK = threading.Lock()


def _cancel_check(job_id: str):
    from .job_state import is_cancelled

    return lambda: is_cancelled(job_id)


def _progress(job_id: str):
    def on_progress(frames_done: int, total_frames: int) -> None:
        if total_frames > 0:
            progress = min(99, int((frames_done / total_frames) * 100))
        else:
            progress = min(99, frames_done % 100)
        _update_job(job_id, status="processing", progress=progress)

    return on_progress


def _save_processed_video(job_id: str, video_url: str, style: str, user_id: Optional[int], source: str) -> None:
    try:
        from django.contrib.auth.models import User
        from .models import ProcessedVideo
        user = User.objects.get(pk=user_id) if user_id else None
        ProcessedVideo.objects.update_or_create(
            job_id=job_id,
            defaults={"video_url": video_url, "style": style, "user": user, "source": source},
        )
    except Exception:
        pass


@shared_task(bind=True, soft_time_limit=60 * 58, time_limit=60 * 60)
def process_webcam_video(
    self,
    job_id: str,
    temp_path: str,
    style: Optional[str] = None,
    user_id: Optional[int] = None,
    source: str = "webcam",
    temporal: bool = True,
    start: float = 0.0,
    end: Optional[float] = None,
    intensity: float = 1.0,
    duration: Optional[float] = None,
) -> None:
    with _RENDER_LOCK:
        _run_webcam_video(job_id, temp_path, style, user_id, source, temporal, start, end, intensity, duration)


def _run_webcam_video(job_id, temp_path, style, user_id, source, temporal, start, end, intensity, duration) -> None:
    try:
        if _cancel_check(job_id)():
            raise JobCancelled()
        model_path, selected_style = resolve_style_model(settings.BASE_DIR, style)
        _update_job(job_id, status="processing", progress=0, error=None, style=selected_style)

        input_abs = default_storage.path(temp_path)
        output_rel = f"output/video-{job_id}.mp4"
        output_abs = default_storage.path(output_rel)
        os.makedirs(os.path.dirname(output_abs), exist_ok=True)

        written_abs = _process_webcam_video_fast(
            input_abs,
            output_abs,
            model_path,
            progress_callback=_progress(job_id),
            temporal=temporal,
            start=start,
            end=end,
            intensity=intensity,
            should_stop=_cancel_check(job_id),
            duration=duration,
        )
        output_rel = os.path.join(os.path.dirname(output_rel), os.path.basename(written_abs))
        video_url = f"{settings.MEDIA_URL}{output_rel}"
        _update_job(
            job_id,
            status="completed",
            progress=100,
            video_url=video_url,
            error=None,
            style=selected_style,
        )
        _save_processed_video(job_id, video_url, selected_style, user_id, source)
    except JobCancelled:
        _update_job(job_id, status="cancelled", error=None)
    except Exception as exc:
        _update_job(job_id, status="failed", progress=0, error=_friendly_error(exc))
    finally:
        try:
            default_storage.delete(temp_path)
        except Exception:
            pass


def _process_adain_video(
    input_abs: str,
    output_abs: str,
    style_bgr,
    alpha: float,
    progress_callback,
    max_side: int = 512,
    target_fps: float = 8.0,
    temporal: bool = True,
    start: float = 0.0,
    end: Optional[float] = None,
    should_stop=None,
    duration: Optional[float] = None,
) -> str:
    """Arbitrary-style video: AdaIN per frame with the style features encoded once. Returns the path written."""
    from .adain import get_model

    model = get_model()
    style_feat = model.encode_style(style_bgr)
    return _stylize_frames(
        input_abs, output_abs, lambda frame: model.stylize(frame, style_feat, alpha=alpha, max_side=max_side),
        progress_callback, temporal=temporal, start=start, end=end, should_stop=should_stop, target_fps=target_fps,
        duration=duration,
    )


@shared_task(bind=True, soft_time_limit=60 * 58, time_limit=60 * 60)
def process_adain_video(
    self,
    job_id: str,
    temp_video_path: str,
    temp_style_path: str,
    alpha: float = 1.0,
    user_id: Optional[int] = None,
    source: str = "upload",
    temporal: bool = True,
    start: float = 0.0,
    end: Optional[float] = None,
    duration: Optional[float] = None,
) -> None:
    with _RENDER_LOCK:
        _run_adain_video(job_id, temp_video_path, temp_style_path, alpha, user_id, source, temporal, start, end, duration)


def _run_adain_video(job_id, temp_video_path, temp_style_path, alpha, user_id, source, temporal, start, end, duration) -> None:
    import cv2

    try:
        if _cancel_check(job_id)():
            raise JobCancelled()
        _update_job(job_id, status="processing", progress=0, error=None, style="custom")
        style_bgr = cv2.imread(default_storage.path(temp_style_path), cv2.IMREAD_COLOR)
        if style_bgr is None:
            raise ValueError("Could not read the style image.")

        output_rel = f"output/video-{job_id}.mp4"
        output_abs = default_storage.path(output_rel)
        os.makedirs(os.path.dirname(output_abs), exist_ok=True)

        written_abs = _process_adain_video(
            default_storage.path(temp_video_path), output_abs, style_bgr, alpha, progress_callback=_progress(job_id),
            temporal=temporal, start=start, end=end, should_stop=_cancel_check(job_id), duration=duration,
        )
        output_rel = os.path.join(os.path.dirname(output_rel), os.path.basename(written_abs))
        video_url = f"{settings.MEDIA_URL}{output_rel}"
        _update_job(job_id, status="completed", progress=100, video_url=video_url, error=None, style="custom")
        _save_processed_video(job_id, video_url, "custom", user_id, source)
    except JobCancelled:
        _update_job(job_id, status="cancelled", error=None)
    except Exception as exc:
        _update_job(job_id, status="failed", progress=0, error=_friendly_error(exc))
    finally:
        for path in (temp_video_path, temp_style_path):
            try:
                default_storage.delete(path)
            except Exception:
                pass
