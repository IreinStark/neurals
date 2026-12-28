/**
 * Paints a video in the browser, for sites whose server has no painting models (the free hosted backend).
 * Same frame rate as the server (8 a second). There is no optical flow here: areas where the scene stands
 * still keep the previous painting, which removes most flicker on a steady camera, less on a moving one.
 */
import { BufferTarget, CanvasSource, Mp4OutputFormat, Output, WebMOutputFormat, getFirstEncodableVideoCodec } from "mediabunny";

export const VIDEO_FPS = 8;
/** Longer clips would take many minutes, so people are asked to trim. */
export const MAX_SECONDS = 60;
const CELL = 8;

export interface PaintedFrame {
  pixels: Uint8ClampedArray;
  width: number;
  height: number;
}
export interface BrowserVideoOptions {
  start?: number;
  end?: number;
  duration?: number;
  /** 0–1: how much of the painting shows over the original. */
  intensity?: number;
  paint: (video: HTMLVideoElement, scratch: HTMLCanvasElement) => Promise<PaintedFrame>;
  onProgress: (percent: number) => void;
  isCancelled: () => boolean;
}

/** Mean brightness of each 8×8 block. Averaging hides camera noise. */
export function blockLuma(rgba: Uint8ClampedArray, width: number, height: number): Float32Array {
  const cols = Math.ceil(width / CELL);
  const sum = new Float32Array(cols * Math.ceil(height / CELL));
  const count = new Float32Array(sum.length);
  for (let y = 0, i = 0; y < height; y++) {
    const row = ((y / CELL) | 0) * cols;
    for (let x = 0; x < width; x++, i += 4) {
      const c = row + ((x / CELL) | 0);
      sum[c]! += 0.299 * rgba[i]! + 0.587 * rgba[i + 1]! + 0.114 * rgba[i + 2]!;
      count[c]!++;
    }
  }
  return sum.map((s, i) => s / count[i]!);
}

/** Keeps the previous painting where the scene has not changed. Edits `painted` in place. */
export class StillAreas {
  private last: Uint8ClampedArray | null = null;
  /** The brightness that the kept painting belongs to, so slow light changes are noticed too. */
  private seen: Float32Array | null = null;

  constructor(
    private readonly hold = 0.85,
    private readonly tolerance = 3,
  ) {}

  step(content: Uint8ClampedArray, painted: Uint8ClampedArray, width: number, height: number): void {
    const luma = blockLuma(content, width, height);
    const { last, seen } = this;
    if (last && seen && last.length === painted.length) {
      const cols = Math.ceil(width / CELL);
      const rows = Math.ceil(height / CELL);
      const keep = new Float32Array(luma.length);
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          // a block next to movement is let go as well, or outlines would leave a trail
          let still = true;
          for (let y = Math.max(0, r - 1); still && y <= Math.min(rows - 1, r + 1); y++)
            for (let x = Math.max(0, c - 1); x <= Math.min(cols - 1, c + 1); x++)
              if (Math.abs(luma[y * cols + x]! - seen[y * cols + x]!) > this.tolerance) still = false;
          keep[r * cols + c] = still ? this.hold : 0;
        }
      }
      for (let y = 0, i = 0; y < height; y++) {
        const fy = Math.min(rows - 1, Math.max(0, (y + 0.5) / CELL - 0.5));
        const y0 = fy | 0;
        const y1 = Math.min(rows - 1, y0 + 1);
        const ty = fy - y0;
        for (let x = 0; x < width; x++, i += 4) {
          const fx = Math.min(cols - 1, Math.max(0, (x + 0.5) / CELL - 0.5));
          const x0 = fx | 0;
          const x1 = Math.min(cols - 1, x0 + 1);
          const tx = fx - x0;
          const top = keep[y0 * cols + x0]! * (1 - tx) + keep[y0 * cols + x1]! * tx;
          const bottom = keep[y1 * cols + x0]! * (1 - tx) + keep[y1 * cols + x1]! * tx;
          const k = top * (1 - ty) + bottom * ty;
          if (k > 0) for (let p = i; p < i + 3; p++) painted[p] = last[p]! * k + painted[p]! * (1 - k);
        }
      }
      for (let i = 0; i < luma.length; i++) luma[i] = seen[i]! * keep[i]! + luma[i]! * (1 - keep[i]!);
    }
    this.last = painted.slice();
    this.seen = luma;
  }
}

/** The moments to paint, in seconds. */
export function frameTimes(start: number, end: number): number[] {
  const count = Math.max(1, Math.round((end - start) * VIDEO_FPS));
  return Array.from({ length: count }, (_, i) => start + i / VIDEO_FPS);
}

const once = (el: HTMLVideoElement, event: string, ms: number) =>
  new Promise<void>((resolve, reject) => {
    const finish = (err?: Error) => {
      clearTimeout(timer);
      el.removeEventListener(event, ok);
      el.removeEventListener("error", bad);
      if (err) reject(err);
      else resolve();
    };
    const ok = () => finish();
    const bad = () => finish(new Error("This browser can't read that video. Try an MP4 or WebM file."));
    const timer = setTimeout(() => finish(new Error("Reading the video took too long. Try a shorter clip.")), ms);
    el.addEventListener(event, ok);
    el.addEventListener("error", bad);
  });

export async function paintVideo(file: Blob, o: BrowserVideoOptions): Promise<Blob> {
  const url = URL.createObjectURL(file);
  const video = document.createElement("video");
  Object.assign(video, { muted: true, playsInline: true, preload: "auto" });
  let output: Output<Mp4OutputFormat | WebMOutputFormat, BufferTarget> | null = null;
  try {
    const loaded = once(video, "loadeddata", 20_000);
    video.src = url;
    await loaded;
    const length = Number.isFinite(video.duration) ? video.duration : (o.duration ?? 0);
    const start = o.start ?? 0;
    const end = Math.min(o.end ?? length, length || Infinity);
    if (!(end > start) || !Number.isFinite(end)) throw new Error("The length of this video couldn't be read. Try an MP4 file.");
    if (end - start > MAX_SECONDS) throw new Error(`Videos are painted in your browser here, so pick up to ${MAX_SECONDS} seconds with the trim handles.`);

    const times = frameTimes(start, end);
    const scratch = document.createElement("canvas"); // `paint` draws the original frame here, at painting size
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    const still = new StillAreas();
    const blend = Math.max(0, Math.min(1, o.intensity ?? 1));
    let source: CanvasSource | null = null;

    for (const [i, t] of times.entries()) {
      if (o.isCancelled()) throw new Error("cancelled");
      if (Math.abs(video.currentTime - t) > 0.001 || i === 0) {
        const seeked = once(video, "seeked", 15_000);
        video.currentTime = Math.min(t, Math.max(0, length - 0.02));
        await seeked;
      }
      const frame = await o.paint(video, scratch);
      if (o.isCancelled()) throw new Error("cancelled");
      const { width, height } = frame;
      const painted = new Uint8ClampedArray(frame.pixels);
      const content = scratch.getContext("2d")!.getImageData(0, 0, width, height).data;
      if (blend < 1) for (let p = 0; p < painted.length; p++) painted[p] = painted[p]! * blend + content[p]! * (1 - blend);
      still.step(content, painted, width, height);

      if (!source) {
        canvas.width = width;
        canvas.height = height;
        // H.264 plays everywhere; browsers that can't write it get WebM
        const avc = await getFirstEncodableVideoCodec(["avc"], { width, height });
        const codec = avc ?? (await getFirstEncodableVideoCodec(["vp9", "vp8"], { width, height }));
        if (!codec) throw new Error("This browser can't save video. Try Chrome or Safari.");
        output = new Output({ format: avc ? new Mp4OutputFormat({ fastStart: "in-memory" }) : new WebMOutputFormat(), target: new BufferTarget() });
        source = new CanvasSource(canvas, { codec, bitrate: 4_000_000 });
        output.addVideoTrack(source, { frameRate: VIDEO_FPS });
        await output.start();
      }
      ctx.putImageData(new ImageData(painted, width, height), 0, 0);
      await source.add(i / VIDEO_FPS, 1 / VIDEO_FPS);
      o.onProgress(((i + 1) / times.length) * 100);
    }
    await output!.finalize();
    return new Blob([output!.target.buffer!], { type: output!.format instanceof Mp4OutputFormat ? "video/mp4" : "video/webm" });
  } catch (err) {
    if (output && output.state !== "finalized") await output.cancel().catch(() => undefined);
    throw err;
  } finally {
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
}
