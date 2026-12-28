"""
Makes the two test clips for evaluate_temporal.py from photos in the repo, so the numbers can be repeated.

    python scripts/make_eval_clips.py --out /tmp/clips      # writes pan.avi and zoom.avi

Each clip moves a camera over a still photo and adds light sensor noise, which is what makes
per-frame styling flicker on real footage.
"""
import argparse
from pathlib import Path

import cv2
import numpy as np

PUBLIC = Path(__file__).resolve().parents[2] / "frontend" / "public"
CLIPS = {"pan": PUBLIC / "dog.jpg", "zoom": PUBLIC / "home" / "styled4.jpg"}


def frames(photo: np.ndarray, kind: str, count: int, width=384, height=256, seed=3):
    # Shrink the photo first: sampling a large photo directly skips pixels and makes the clip shimmer.
    shrink = max(width / (photo.shape[1] * 0.75), height / (photo.shape[0] * 0.75))
    if shrink < 1:
        photo = cv2.resize(photo, None, fx=shrink, fy=shrink, interpolation=cv2.INTER_AREA)
    h, w = photo.shape[:2]
    rng = np.random.default_rng(seed)
    for t in range(count):
        scale = 1.0 if kind == "pan" else 1.0 - 0.006 * t
        crop_w = min(w * 0.75 * scale, h * 0.75 * scale * width / height)
        crop_h = crop_w * height / width
        x = (w - crop_w) / 2 + ((t - count / 2) * w * 0.003 if kind == "pan" else 0)
        m = np.float32([[crop_w / width, 0, x], [0, crop_h / height, (h - crop_h) / 2]])
        f = cv2.warpAffine(photo, m, (width, height), flags=cv2.INTER_CUBIC | cv2.WARP_INVERSE_MAP)
        yield np.clip(f + rng.normal(0, 2, f.shape), 0, 255).astype(np.uint8)


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--out", default="clips")
    p.add_argument("--frames", type=int, default=41)
    args = p.parse_args()
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    for kind, path in CLIPS.items():
        photo = cv2.imread(str(path))
        writer = cv2.VideoWriter(str(out / f"{kind}.avi"), cv2.VideoWriter_fourcc(*"FFV1"), 20, (384, 256))
        for f in frames(photo, kind, args.frames):
            writer.write(f)
        writer.release()
        print(out / f"{kind}.avi")


if __name__ == "__main__":
    main()
