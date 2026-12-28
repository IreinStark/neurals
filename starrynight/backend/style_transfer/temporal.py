"""
Flow-guided temporal stabilization for per-frame style transfer.

Per-frame stylization (TransformerNet or AdaIN) treats every frame independently, so small
input changes produce large texture changes between frames: flicker. ReCoNet avoids this by
training with a temporal loss; this module enforces the same constraint at inference time,
with no retraining (in the spirit of Ruder et al. 2016's flow-based initialisation):

    O_t = M_t ⊙ (λ · W(O_{t-1}) + (1 − λ) · S_t)  +  (1 − M_t) ⊙ S_t

  S_t        per-frame stylized frame t
  W(O_{t-1}) previous *output* warped into frame t with backward optical flow (t → t−1)
  M_t        reliability mask: forward–backward flow consistency, moved content matches, in-bounds, softened
  λ          temporal blend (0 = per-frame, → 1 = maximally smooth)

Occluded / newly revealed pixels (M_t = 0) take the fresh stylization, so moving objects
don't leave trails. Flow is computed on the *content* frames (where motion is real), at
reduced resolution for speed, then scaled up.

Detail preservation (``detail_sigma``): blending whole frames recursively also low-pass filters
them (every warp resamples), which washes out brush texture: in our measurements sharpness
halved and the style distance doubled. By default only the low frequencies are blended over time
and the current frame's high-frequency detail (σ = detail_sigma) is added back:

    O_t = G_σ * [M_t ⊙ (λ W(O_{t-1}) + (1−λ) S_t) + (1−M_t) ⊙ S_t]  +  (S_t − G_σ * S_t)

Texture carry (``detail_carry``): most of the remaining flicker is brush texture redrawn differently
on every frame. A share τ of the texture therefore also comes from the previous output, moved along
the flow and masked the same way, so strokes travel with the scene. Averaging two textures weakens
both, so the result is scaled back to the local strength of this frame's own texture:

    H_t = g ⊙ (τM_t ⊙ H(W(O_{t-1})) + (1−τM_t) ⊙ H(S_t)),   H(x) = x − G_σ * x

The previous output is kept in floating point and warped with Lanczos resampling, because rounding
and linear resampling on every frame are what blurred earlier versions. ``detail_carry=0`` switches
it off; ``detail_sigma=0`` gives plain full-frame blending (smoothest, but blurry).
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Optional

import cv2
import numpy as np


def _farneback(a_gray: np.ndarray, b_gray: np.ndarray) -> np.ndarray:
    return cv2.calcOpticalFlowFarneback(
        a_gray, b_gray, None, pyr_scale=0.5, levels=4, winsize=21, iterations=3, poly_n=7, poly_sigma=1.5, flags=0
    )


def _texture_energy(detail: np.ndarray) -> np.ndarray:
    """Local strength of a texture layer (mean square over colour, averaged over a small area)."""
    return cv2.GaussianBlur(np.mean(detail * detail, axis=2), (0, 0), 4.0)


def _local_contrast(gray: np.ndarray) -> np.ndarray:
    g = gray.astype(np.float32)
    return np.sqrt(np.maximum(cv2.blur(g * g, (5, 5)) - cv2.blur(g, (5, 5)) ** 2, 0))


def _remap(img: np.ndarray, flow: np.ndarray, border=cv2.BORDER_REPLICATE) -> np.ndarray:
    h, w = flow.shape[:2]
    gx, gy = np.meshgrid(np.arange(w, dtype=np.float32), np.arange(h, dtype=np.float32))
    return cv2.remap(img, gx + flow[..., 0], gy + flow[..., 1], cv2.INTER_LINEAR, borderMode=border)


@dataclass
class TemporalStabilizer:
    """Stateful: feed frames in order with `step(content, stylized)`. Call `reset()` between clips."""

    blend: float = 0.8
    detail_sigma: float = 1.0
    detail_carry: float = 0.6
    flow_scale: float = 0.5
    consistency_px: float = 1.5
    match_tolerance: float = 10.0
    mask_blur: int = 7
    _prev_gray: Optional[np.ndarray] = field(default=None, init=False, repr=False)
    _prev_out: Optional[np.ndarray] = field(default=None, init=False, repr=False)
    last_mask_mean: float = field(default=0.0, init=False)

    def reset(self) -> None:
        self._prev_gray = None
        self._prev_out = None

    def _flows(self, gray: np.ndarray):
        """Backward (t→t−1) and forward (t−1→t) flow at full resolution."""
        h, w = gray.shape
        s = self.flow_scale
        if s < 1.0:
            small = (max(8, int(w * s)), max(8, int(h * s)))
            a = cv2.resize(gray, small, interpolation=cv2.INTER_AREA)
            b = cv2.resize(self._prev_gray, small, interpolation=cv2.INTER_AREA)
        else:
            a, b = gray, self._prev_gray
        back = _farneback(a, b)
        fwd = _farneback(b, a)
        if s < 1.0:
            back = cv2.resize(back, (w, h), interpolation=cv2.INTER_LINEAR) / s
            fwd = cv2.resize(fwd, (w, h), interpolation=cv2.INTER_LINEAR) / s
        return back, fwd

    def step(self, content_bgr: np.ndarray, stylized_bgr: np.ndarray) -> np.ndarray:
        if content_bgr.shape[:2] != stylized_bgr.shape[:2]:
            content_bgr = cv2.resize(content_bgr, (stylized_bgr.shape[1], stylized_bgr.shape[0]), interpolation=cv2.INTER_AREA)
        gray = cv2.cvtColor(content_bgr, cv2.COLOR_BGR2GRAY)

        if self._prev_gray is None or self._prev_gray.shape != gray.shape or self.blend <= 0:
            self._prev_gray, self._prev_out = gray, stylized_bgr.astype(np.float32)
            self.last_mask_mean = 0.0
            return stylized_bgr

        back, fwd = self._flows(gray)
        h, w = gray.shape
        gx, gy = np.meshgrid(np.arange(w, dtype=np.float32), np.arange(h, dtype=np.float32))
        mx, my = gx + back[..., 0], gy + back[..., 1]

        # Forward–backward consistency: following back then forward should return to the start.
        fwd_at = _remap(fwd, back)
        err = np.hypot(back[..., 0] + fwd_at[..., 0], back[..., 1] + fwd_at[..., 1])
        motion = np.hypot(back[..., 0], back[..., 1])
        reliable = (err < self.consistency_px + 0.05 * motion) & (mx >= 0) & (mx <= w - 1) & (my >= 0) & (my <= h - 1)
        # Flow can agree with itself and still be wrong (a plain object crossing the frame), so the moved
        # previous content also has to look like this frame. Averaging over 5×5 px ignores sensor noise.
        moved = _remap(self._prev_gray, back)
        mismatch = cv2.blur(cv2.absdiff(moved, gray).astype(np.float32), (5, 5))
        # Busy texture differs more from tiny alignment errors, so the limit grows a little with contrast.
        contrast = np.minimum(_local_contrast(gray), _local_contrast(moved))
        reliable &= mismatch < self.match_tolerance + np.minimum(0.5 * contrast, 6.0)
        mask = reliable.astype(np.float32)
        if self.mask_blur > 1:
            k = self.mask_blur | 1
            mask = cv2.GaussianBlur(mask, (k, k), 0) * reliable  # soften edges, keep holes hard
        self.last_mask_mean = float(mask.mean())

        carry_detail = self.detail_sigma > 0 and self.detail_carry > 0
        interpolation = cv2.INTER_LANCZOS4 if carry_detail else cv2.INTER_LINEAR
        warped = cv2.remap(self._prev_out, mx, my, interpolation, borderMode=cv2.BORDER_REPLICATE)
        cur = stylized_bgr.astype(np.float32)
        m = mask[..., None]
        if self.detail_sigma > 0:
            low_prev = cv2.GaussianBlur(warped, (0, 0), self.detail_sigma)
            low_cur = cv2.GaussianBlur(cur, (0, 0), self.detail_sigma)
            low = low_cur + self.blend * m * (low_prev - low_cur)
            fresh = cur - low_cur
            detail = fresh
            if carry_detail:
                detail = fresh + self.detail_carry * m * ((warped - low_prev) - fresh)
                gain = np.sqrt((_texture_energy(fresh) + 1.0) / (_texture_energy(detail) + 1.0))
                detail = detail * np.clip(gain, 1.0, 1.6)[..., None]
            out = low + detail
        else:
            out = cur + self.blend * m * (warped - cur)
        out = np.clip(out, 0, 255).astype(np.float32)

        self._prev_gray, self._prev_out = gray, out
        return np.rint(out).astype(np.uint8)


def stabilize_frames(contents, stylized, blend: float = 0.8, detail_sigma: float = 1.0, detail_carry: float = 0.6):
    """Convenience: stabilize two aligned frame sequences (lists of BGR arrays)."""
    stab = TemporalStabilizer(blend=blend, detail_sigma=detail_sigma, detail_carry=detail_carry)
    return [stab.step(c, s) for c, s in zip(contents, stylized)]
