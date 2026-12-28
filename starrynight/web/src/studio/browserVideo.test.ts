import { describe, expect, it } from "vitest";
import { blockLuma, frameTimes, StillAreas } from "./browserVideo";

const W = 64;
const H = 32;
const picture = (at: (x: number, y: number) => number) => {
  const d = new Uint8ClampedArray(W * H * 4).fill(255);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) d.fill(at(x, y), (y * W + x) * 4, (y * W + x) * 4 + 3);
  return d;
};
const noise = () => picture(() => 90 + Math.random() * 60);
const change = (a: Uint8ClampedArray, b: Uint8ClampedArray, from = 0, to = W) => {
  let sum = 0;
  for (let y = 0; y < H; y++) for (let x = from; x < to; x++) sum += Math.abs(a[(y * W + x) * 4]! - b[(y * W + x) * 4]!);
  return sum / (H * (to - from));
};

describe("painting video in the browser", () => {
  it("paints 8 frames a second of the chosen part", () => {
    expect(frameTimes(2, 4)).toHaveLength(16);
    expect(frameTimes(2, 4)[1]).toBe(2.125);
    expect(frameTimes(0, 0.01)).toEqual([0]);
  });

  it("measures brightness per block, also at the uneven edge", () => {
    expect([...blockLuma(picture((x) => (x < 32 ? 10 : 200)), W, H)].slice(0, 8).map(Math.round)).toEqual([10, 10, 10, 10, 200, 200, 200, 200]);
    expect(blockLuma(new Uint8ClampedArray(10 * 9 * 4), 10, 9)).toHaveLength(4);
  });

  it("stops a still scene from flickering", () => {
    const still = new StillAreas();
    const scene = picture((x) => x * 2);
    let before = noise();
    still.step(scene, before, W, H);
    const raw = change(noise(), noise());
    let last = 0;
    for (let i = 0; i < 8; i++) {
      const frame = noise();
      still.step(scene, frame, W, H);
      last = change(before, frame);
      before = frame;
    }
    expect(last).toBeLessThan(0.3 * raw);
  });

  it("draws moving things fresh, so they leave no trail", () => {
    const still = new StillAreas();
    let painted = new Uint8ClampedArray();
    for (let i = 0; i < 6; i++) {
      const frame = picture((x) => (x >= i * 8 && x < i * 8 + 8 ? 250 : 60));
      painted = frame.slice();
      still.step(frame, painted, W, H);
      expect(change(painted, frame, 0, W)).toBeLessThan(1);
    }
  });

  it("follows light that changes slowly", () => {
    const still = new StillAreas();
    for (let i = 0; i < 40; i++) {
      const frame = picture(() => 200 - i);
      const painted = frame.slice();
      still.step(frame, painted, W, H);
      expect(change(painted, frame)).toBeLessThan(5);
    }
  });
});
