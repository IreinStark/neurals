import numpy as np
import cv2
from django.test import SimpleTestCase

from style_transfer.temporal import TemporalStabilizer


def _scene(w=200, h=120, seed=0):
    rng = np.random.default_rng(seed)
    return cv2.GaussianBlur(rng.integers(0, 255, (h, w * 3, 3), dtype=np.uint8), (0, 0), 3)


def _flicker(img, rng, amount=30):
    """Imitate per-frame stylization flicker: blotchy colour/brightness shifts that change every frame."""
    noise = cv2.GaussianBlur(rng.normal(0, 1, img.shape).astype(np.float32), (0, 0), 8)
    noise *= amount / (noise.std() + 1e-6)
    return np.clip(img.astype(float) + noise, 0, 255).astype(np.uint8)


def _sharpness(img):
    return cv2.Laplacian(cv2.cvtColor(img, cv2.COLOR_BGR2GRAY), cv2.CV_64F).var()


class TemporalStabilizerTests(SimpleTestCase):
    def test_first_frame_passes_through_unchanged(self):
        s = TemporalStabilizer()
        img = _scene()[:, :200]
        self.assertTrue(np.array_equal(s.step(img, img), img))

    def test_blend_zero_is_plain_per_frame(self):
        rng = np.random.default_rng(1)
        s = TemporalStabilizer(blend=0.0)
        base = _scene()[:, :200]
        for _ in range(3):
            styl = _flicker(base, rng)
            self.assertTrue(np.array_equal(s.step(base, styl), styl))

    def test_reduces_frame_to_frame_change_on_a_static_scene(self):
        rng = np.random.default_rng(2)
        content = _scene()[:, :200]
        s = TemporalStabilizer()
        raw, out = [], []
        for _ in range(12):
            styl = _flicker(content, rng)
            raw.append(styl)
            out.append(s.step(content, styl))
        diff = lambda seq: np.mean([np.abs(a.astype(int) - b.astype(int)).mean() for a, b in zip(seq[5:], seq[6:])])  # noqa: E731
        self.assertLess(diff(out), 0.5 * diff(raw))

    def test_follows_motion_when_the_camera_pans(self):
        """On a pan the stabilized output must move with the scene: no freezing, no ghost trails."""
        rng = np.random.default_rng(3)
        big = np.full((120, 600, 3), 40, np.uint8)
        for _ in range(60):  # distinct shapes give optical flow something real to track
            x, y = int(rng.integers(0, 600)), int(rng.integers(0, 120))
            color = tuple(int(c) for c in rng.integers(60, 255, 3))
            cv2.circle(big, (x, y), int(rng.integers(5, 18)), color, -1)
        big = cv2.GaussianBlur(big, (0, 0), 1)
        s = TemporalStabilizer()
        outs = [s.step(big[:, i * 6 : i * 6 + 200], big[:, i * 6 : i * 6 + 200]) for i in range(10)]
        truth = big[:, 54:254].astype(int)
        err = np.abs(outs[-1].astype(int) - truth)[:, 20:-20].mean()
        frozen = np.abs(outs[0].astype(int) - truth)[:, 20:-20].mean()
        self.assertLess(err, 0.05 * frozen)

    def test_keeps_texture_sharp(self):
        """Default (detail-preserving) mode must not blur the style texture away."""
        rng = np.random.default_rng(6)
        content = _scene(seed=6)[:, :200]
        texture = rng.integers(0, 255, content.shape, dtype=np.uint8)  # high-frequency "brushwork"
        s = TemporalStabilizer()
        outs = [s.step(content, _flicker(texture, rng)) for _ in range(10)]
        self.assertGreater(_sharpness(outs[-1]), 0.8 * _sharpness(texture))

    def test_full_frame_mode_is_smoother_but_blurrier(self):
        rng = np.random.default_rng(7)
        content = _scene(seed=7)[:, :200]
        texture = rng.integers(0, 255, content.shape, dtype=np.uint8)
        full, detail = TemporalStabilizer(detail_sigma=0, still_hold=0), TemporalStabilizer(still_hold=0)
        for _ in range(10):
            styl = _flicker(texture, rng)
            a, b = full.step(content, styl), detail.step(content, styl)
        self.assertLess(_sharpness(a), _sharpness(b))

    def test_a_fast_plain_object_is_not_smeared(self):
        """Optical flow can't follow a flat disc moving 12 px a frame; those pixels must come from the new frame."""
        background = _scene(w=400, h=160, seed=8)[:, :400]
        s = TemporalStabilizer()
        for i in range(12):
            frame = background.copy()
            cv2.circle(frame, (60 + i * 12, 80), 25, (30, 30, 230), -1)
            out = s.step(frame, frame)
        x = 60 + 11 * 12
        near = np.abs(out.astype(int) - frame.astype(int))[45:115, x - 75 : x + 35]
        self.assertLess(near.mean(), 4)

    def test_texture_flicker_is_reduced_without_losing_sharpness(self):
        """Strokes redrawn on every frame are carried along with the scene instead (TC-INT-01: at least 35% lower)."""
        rng = np.random.default_rng(9)
        content = _scene(seed=9)[:, :200]
        strokes = rng.normal(0, 25, content.shape)
        carried, colour_only = TemporalStabilizer(), TemporalStabilizer(detail_carry=0)
        raw, a, b = [], [], []
        for _ in range(12):
            styl = np.clip(content + strokes + rng.normal(0, 15, content.shape), 0, 255).astype(np.uint8)
            raw.append(styl)
            a.append(carried.step(content, styl))
            b.append(colour_only.step(content, styl))
        change = lambda seq: np.mean([np.abs(p.astype(int) - q.astype(int)).mean() for p, q in zip(seq[4:], seq[5:])])  # noqa: E731
        self.assertLess(change(a), 0.65 * change(raw))
        self.assertLess(change(a), change(b))
        self.assertGreater(_sharpness(a[-1]), 0.75 * _sharpness(raw[-1]))

    def test_still_areas_stand_still(self):
        """A fixed camera: the wall must not shimmer because a person walks past it."""
        rng = np.random.default_rng(10)
        room = _scene(w=300, h=160, seed=10)[:, :300]
        s = TemporalStabilizer()
        raw, out = [], []
        for i in range(12):
            content = np.clip(room + rng.normal(0, 2, room.shape), 0, 255).astype(np.uint8)
            cv2.circle(content, (20 + i * 5, 80), 10, (20, 20, 20), -1)
            styl = np.clip(room + rng.normal(0, 15, room.shape), 0, 255).astype(np.uint8)
            raw.append(styl[:, 150:].astype(int))
            out.append(s.step(content, styl)[:, 150:].astype(int))
        change = lambda seq: np.mean([np.abs(p - q).mean() for p, q in zip(seq[4:], seq[5:])])  # noqa: E731
        self.assertLess(change(out), 0.15 * change(raw))

    def test_follows_slowly_changing_light(self):
        """Holding a still scene must not freeze it while the lights dim one step a frame."""
        room = _scene(seed=11)[:, :200]
        s = TemporalStabilizer()
        for i in range(40):
            frame = np.clip(room.astype(int) - i, 0, 255).astype(np.uint8)
            out = s.step(frame, frame)
        self.assertLess(np.abs(out.astype(int) - frame).mean(), 6)

    def test_reset_starts_a_new_clip(self):
        s = TemporalStabilizer()
        a = _scene(seed=4)[:, :200]
        b = _scene(seed=5)[:, :200]
        s.step(a, a)
        s.reset()
        self.assertTrue(np.array_equal(s.step(b, b), b))
