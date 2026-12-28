import os
import tempfile
from unittest.mock import patch

import cv2
import numpy as np
from django.test import SimpleTestCase

from style_transfer.tasks import open_browser_playable_writer


class _FakeWriter:
    def __init__(self, ok):
        self.ok = ok

    def isOpened(self):
        return self.ok

    def release(self):
        pass


class BrowserPlayableWriterTests(SimpleTestCase):
    def test_writes_a_real_file_with_an_available_codec(self):
        with tempfile.TemporaryDirectory() as d:
            writer, path = open_browser_playable_writer(os.path.join(d, "out.mp4"), 10.0, (64, 48))
            for i in range(5):
                writer.write(np.full((48, 64, 3), i * 40, np.uint8))
            writer.release()
            self.assertTrue(os.path.getsize(path) > 0)
            self.assertIn(os.path.splitext(path)[1], {".mp4", ".webm"})

    def test_prefers_h264_then_webm_and_switches_extension(self):
        opened = []

        def fake_writer(path, fourcc, fps, size):
            opened.append(path)
            return _FakeWriter(path.endswith(".webm"))  # pretend H.264 is unavailable

        with patch("cv2.VideoWriter", side_effect=fake_writer):
            _, path = open_browser_playable_writer("/tmp/x/video-1.mp4", 8.0, (640, 360))
        self.assertEqual(opened[0], "/tmp/x/video-1.mp4")
        self.assertEqual(path, "/tmp/x/video-1.webm")

    def test_raises_when_nothing_opens(self):
        with patch("cv2.VideoWriter", side_effect=lambda *a: _FakeWriter(False)):
            with self.assertRaises(ValueError):
                open_browser_playable_writer("/tmp/x/v.mp4", 8.0, (640, 360))


class FastPipelineReturnsWrittenPathTests(SimpleTestCase):
    def test_returns_the_path_actually_written(self):
        import cv2

        from style_transfer import tasks

        with tempfile.TemporaryDirectory() as d:
            src = os.path.join(d, "in.avi")
            w = cv2.VideoWriter(src, cv2.VideoWriter_fourcc(*"MJPG"), 10, (64, 48))
            for i in range(3):
                w.write(np.full((48, 64, 3), i * 60, np.uint8))
            w.release()
            with patch.object(tasks.StyleTransferConfig, "get_loaded_model", return_value=object()), patch.object(
                tasks, "stlye_transfer", side_effect=lambda model, content: content
            ):
                out = tasks._process_webcam_video_fast(src, os.path.join(d, "out.mp4"), "m.pth", lambda *a: None)
            self.assertIsNotNone(out)
            self.assertTrue(os.path.exists(out))
            self.assertGreater(os.path.getsize(out), 0)


class FastPipelineTemporalTests(SimpleTestCase):
    """The video job's stabilization must actually reduce flicker in the written file."""

    def _frame_change(self, path):
        cap = cv2.VideoCapture(path)
        frames = []
        while True:
            ok, f = cap.read()
            if not ok:
                break
            frames.append(f.astype(int))
        cap.release()
        return float(np.mean([np.abs(a - b).mean() for a, b in zip(frames[2:], frames[3:])]))

    def test_temporal_flag_reduces_frame_to_frame_flicker(self):
        from style_transfer import tasks

        rng = np.random.default_rng(0)

        def flickery_style(model, content):  # stand-in for per-frame stylization flicker (blotchy shifts)
            noise = cv2.GaussianBlur(rng.normal(0, 1, content.shape).astype(np.float32), (0, 0), 8)
            return np.clip(content.astype(float) + noise * (40 / (noise.std() + 1e-6)), 0, 255)

        with tempfile.TemporaryDirectory() as d:
            src = os.path.join(d, "in.avi")
            still = cv2.GaussianBlur(rng.integers(0, 255, (360, 640, 3), dtype=np.uint8), (0, 0), 4)
            w = cv2.VideoWriter(src, cv2.VideoWriter_fourcc(*"MJPG"), 8, (640, 360))
            for _ in range(10):
                w.write(still)
            w.release()
            outs = {}
            with patch.object(tasks.StyleTransferConfig, "get_loaded_model", return_value=object()), patch.object(
                tasks, "stlye_transfer", side_effect=flickery_style
            ):
                for flag in (False, True):
                    outs[flag] = tasks._process_webcam_video_fast(
                        src, os.path.join(d, f"out_{flag}.mp4"), "m.pth", lambda *a: None, temporal=flag
                    )
            self.assertLess(self._frame_change(outs[True]), 0.6 * self._frame_change(outs[False]))


class TrimAndShapeTests(SimpleTestCase):
    """Only the chosen part of the clip is painted, and portrait videos keep their shape."""

    def _clip(self, d, n=40, size=(48, 96)):  # (width, height): portrait
        src = os.path.join(d, "in.avi")
        w = cv2.VideoWriter(src, cv2.VideoWriter_fourcc(*"MJPG"), 8, size)
        for i in range(n):
            w.write(np.full((size[1], size[0], 3), i * 6, np.uint8))
        w.release()
        return src

    def _run(self, src, out, **kw):
        from style_transfer import tasks

        seen = []
        with patch.object(tasks.StyleTransferConfig, "get_loaded_model", return_value=object()), patch.object(
            tasks, "stlye_transfer", side_effect=lambda model, content: (seen.append(int(content.mean())), content)[1]
        ):
            path = tasks._process_webcam_video_fast(src, out, "m.pth", lambda *a: None, temporal=False, **kw)
        return path, seen

    def test_trim_paints_only_the_chosen_seconds(self):
        with tempfile.TemporaryDirectory() as d:
            _, seen = self._run(self._clip(d), os.path.join(d, "o.mp4"), start=2.0, end=3.0)
        self.assertEqual(len(seen), 8)  # 1 second at 8 fps
        self.assertAlmostEqual(seen[0], 16 * 6, delta=3)  # starts at frame 16 = 2 s

    def test_portrait_video_is_not_squashed(self):
        from style_transfer.tasks import output_frame_size

        self.assertEqual(output_frame_size(1080, 1920), (360, 640))
        self.assertEqual(output_frame_size(1920, 1080), (640, 360))
        with tempfile.TemporaryDirectory() as d:
            path, _ = self._run(self._clip(d, n=4), os.path.join(d, "o.mp4"))
            cap = cv2.VideoCapture(path)
            ok, frame = cap.read()
            cap.release()
        self.assertTrue(ok)
        self.assertEqual(frame.shape[:2], (96, 48))

    def test_cancel_stops_the_render(self):
        from style_transfer import tasks

        with tempfile.TemporaryDirectory() as d, self.assertRaises(tasks.JobCancelled):
            self._run(self._clip(d), os.path.join(d, "o.mp4"), should_stop=lambda: True)

    def test_intensity_blends_with_the_original(self):
        from style_transfer import tasks

        frame = np.full((8, 8, 3), 100, np.uint8)
        with tempfile.TemporaryDirectory() as d:
            src = os.path.join(d, "in.avi")
            w = cv2.VideoWriter(src, cv2.VideoWriter_fourcc(*"MJPG"), 8, (8, 8))
            w.write(frame)
            w.release()
            seen = []

            def stylize(frame_in):
                return np.zeros_like(frame_in)

            def writer_spy(path, fps, size):
                class W:
                    def write(self, f):
                        seen.append(int(f.mean()))

                    def release(self):
                        pass

                return W(), path

            with patch.object(tasks, "open_browser_playable_writer", side_effect=writer_spy):
                tasks._stylize_frames(src, os.path.join(d, "o.mp4"), stylize, lambda *a: None, temporal=False, intensity=0.25)
        self.assertAlmostEqual(seen[0], 75, delta=3)


class BrowserRecordingTests(SimpleTestCase):
    def test_webm_without_a_frame_count_is_read_to_the_end(self):
        """MediaRecorder-style WebM: OpenCV reports a bogus frame count; every frame must still be painted."""
        import subprocess

        from style_transfer import tasks

        with tempfile.TemporaryDirectory() as d:
            src = os.path.join(d, "live.webm")
            try:
                with open(src, "wb") as out:
                    subprocess.run(
                        ["ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=duration=2:size=64x48:rate=8",
                         "-c:v", "libvpx", "-f", "webm", "pipe:1"], stdout=out, check=True)
            except (OSError, subprocess.CalledProcessError):
                self.skipTest("ffmpeg not available")
            seen = []
            with patch.object(tasks.StyleTransferConfig, "get_loaded_model", return_value=object()), patch.object(
                tasks, "stlye_transfer", side_effect=lambda model, content: (seen.append(1), content)[1]
            ):
                tasks._process_webcam_video_fast(src, os.path.join(d, "o.mp4"), "m.pth", lambda *a: None, temporal=False)
        self.assertGreaterEqual(len(seen), 14)

    def test_a_job_cancelled_while_waiting_never_starts(self):
        from style_transfer import tasks

        with patch.object(tasks, "_cancel_check", return_value=lambda: True), patch.object(
            tasks, "resolve_style_model"
        ) as resolve, patch.object(tasks, "_update_job") as update, patch.object(tasks.default_storage, "delete"):
            tasks.process_webcam_video.run("j", "temp/x.mp4", "starry-night")
        resolve.assert_not_called()
        self.assertEqual(update.call_args.kwargs.get("status"), "cancelled")
