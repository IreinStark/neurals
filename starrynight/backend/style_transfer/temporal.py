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

Still areas (``still_hold``): flow is never exactly zero, even on a wall. Where the scene does not move,
the previous output stays in place, unwarped, and is held harder.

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
    detail_carry: float = 0.7
    flow_scale: float = 1.0  # half size is faster but loses small moving things, such as people in the distance
    flow_max_side: int = 640
    consistency_px: float = 1.5
    match_tolerance: float = 10.0
    still_px: float = 0.5
    still_hold: float = 0.95
    mask_blur: int = 7
    _prev_gray: Optional[np.ndarray] = field(default=None, init=False, repr=False)
    _held_gray: Optional[np.ndarray] = field(default=None, init=False, repr=False)
    _prev_out: Optional[np.ndarray] = field(default=None, init=False, repr=False)
    last_mask_mean: float = field(default=0.0, init=False)
    last_still_mean: float = field(default=0.0, init=False)

    def reset(self) -> None:
        self._prev_gray = None
        self._held_gray = None
        self._prev_out = None

    def _flows(self, gray: np.ndarray):
        """Backward (t→t−1) and forward (t−1→t) flow at full resolution."""
        h, w = gray.shape
        s = min(self.flow_scale, self.flow_max_side / max(h, w))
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

    def _behind(self, gray: np.ndarray) -> np.ndarray:
        """Where the held painting shows older light than this frame. Slow changes are invisible from one
        frame to the next but add up, so those areas are let go."""
        return cv2.blur(np.abs(self._held_gray - gray), (5, 5)) > 0.4 * self.match_tolerance

    def _still_areas(self, gray: np.ndarray, back: np.ndarray) -> np.ndarray:
        """1 where the scene does not move, 0 where it does, soft in between.

        Flow is never exactly zero, even on a wall. Following those tiny wrong motions redraws and shifts a
        painting that should stand still, so there the previous output is kept in place and held harder.
        """
        if self.still_hold <= 0:
            return np.zeros(gray.shape, np.float32)
        change = cv2.blur(cv2.absdiff(self._prev_gray, gray).astype(np.float32), (5, 5))
        moving = (np.hypot(back[..., 0], back[..., 1]) > self.still_px) | (change > 0.6 * self.match_tolerance)
        moving |= self._behind(gray)
        near = cv2.dilate(moving.astype(np.uint8), np.ones((5, 5), np.uint8))
        return cv2.GaussianBlur((1 - near).astype(np.float32), (0, 0), 2.0) * (1 - near)

    def step(self, content_bgr: np.ndarray, stylized_bgr: np.ndarray) -> np.ndarray:
        if content_bgr.shape[:2] != stylized_bgr.shape[:2]:
            content_bgr = cv2.resize(content_bgr, (stylized_bgr.shape[1], stylized_bgr.shape[0]), interpolation=cv2.INTER_AREA)
        gray = cv2.cvtColor(content_bgr, cv2.COLOR_BGR2GRAY)

        if self._prev_gray is None or self._prev_gray.shape != gray.shape or self.blend <= 0:
            self._held_gray = gray.astype(np.float32)
            self._prev_gray, self._prev_out = gray, stylized_bgr.astype(np.float32)
            self.last_mask_mean = 0.0
            return stylized_bgr

        back, fwd = self._flows(gray)
        still = self._still_areas(gray, back)
        back = back * (1.0 - still)[..., None]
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
        self.last_still_mean = float(still.mean())

        blend = np.maximum(self.blend, self.still_hold * still)
        in_place = np.hypot(back[..., 0], back[..., 1]) <= self.still_px
        blend = np.where(in_place & self._behind(gray), 0.5 * blend, blend).astype(np.float32)
        # the light that the painting shows after this frame
        held = blend * mask * in_place
        self._held_gray = held * self._held_gray + (1.0 - held) * gray
        blend = blend[..., None]
        carry = np.maximum(self.detail_carry, self.still_hold * still)[..., None]
        carry_detail = self.detail_sigma > 0 and self.detail_carry > 0
        interpolation = cv2.INTER_LANCZOS4 if carry_detail else cv2.INTER_LINEAR
        warped = cv2.remap(self._prev_out, mx, my, interpolation, borderMode=cv2.BORDER_REPLICATE)
        cur = stylized_bgr.astype(np.float32)
        m = mask[..., None]
        if self.detail_sigma > 0:
            low_prev = cv2.GaussianBlur(warped, (0, 0), self.detail_sigma)
            low_cur = cv2.GaussianBlur(cur, (0, 0), self.detail_sigma)
            low = low_cur + blend * m * (low_prev - low_cur)
            fresh = cur - low_cur
            detail = fresh
            if carry_detail:
                detail = fresh + carry * m * ((warped - low_prev) - fresh)
                gain = np.sqrt((_texture_energy(fresh) + 1.0) / (_texture_energy(detail) + 1.0))
                gain = 1.0 + (np.clip(gain, 1.0, 1.6) - 1.0) * (1.0 - still)  # held texture is not weakened
                detail = detail * gain[..., None]
            out = low + detail
        else:
            out = cur + blend * m * (warped - cur)
        out = np.clip(out, 0, 255).astype(np.float32)

        self._prev_gray, self._prev_out = gray, out
        return np.rint(out).astype(np.uint8)


def stabilize_frames(contents, stylized, blend: float = 0.8, detail_sigma: float = 1.0, detail_carry: float = 0.7):
    """Convenience: stabilize two aligned frame sequences (lists of BGR arrays)."""
    stab = TemporalStabilizer(blend=blend, detail_sigma=detail_sigma, detail_carry=detail_carry)
    return [stab.step(c, s) for c, s in zip(contents, stylized)]
