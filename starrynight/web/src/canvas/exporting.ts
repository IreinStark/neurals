/** Save the board as PNG, SVG or a video that replays how it was drawn. */
import type { BoardNode } from "@/contracts/board";
import type { AssetStore } from "./assets";
import { boundsOfNodes, canvasToBlob, drawSvg, inlineImages, outputSize, renderArea } from "./raster";
import { BOARD_PAPER, boardToSvg } from "./svg";

export type ExportFormat = "png" | "svg" | "mp4";
export interface ExportFile {
  blob: Blob;
  name: string;
}
export class ExportError extends Error {}

const PADDING = 40;
const FPS = 30;
const HOLD_MS = 1200;

/** Best first. Chrome and Safari write H.264 MP4; Firefox can only record WebM. */
export const VIDEO_TYPES = [
  "video/mp4;codecs=avc1.42E028",
  "video/mp4;codecs=avc1.42E01E",
  "video/mp4;codecs=vp9",
  "video/mp4",
  "video/webm;codecs=vp9",
  "video/webm",
] as const;

export function pickVideoType(supported: (type: string) => boolean): { type: string; ext: "mp4" | "webm" } | null {
  const type = VIDEO_TYPES.find(supported);
  return type ? { type, ext: type.startsWith("video/mp4") ? "mp4" : "webm" } : null;
}

export interface Step {
  nodes: BoardNode[];
  startMs: number;
  endMs: number;
}

/** Objects in the order they were made, at most `maxSteps` steps in about `targetMs`. */
export function buildTimeline(nodes: readonly BoardNode[], targetMs = 8000, maxSteps = 60): Step[] {
  const ordered = [...nodes].sort((a, b) => a.createdAt - b.createdAt);
  const perStep = Math.ceil(ordered.length / maxSteps) || 1;
  const count = Math.ceil(ordered.length / perStep);
  const ms = Math.min(700, Math.max(100, targetMs / Math.max(1, count)));
  return Array.from({ length: count }, (_, i) => ({
    nodes: ordered.slice(i * perStep, (i + 1) * perStep),
    startMs: i * ms,
    endMs: (i + 1) * ms,
  }));
}

export const fileName = (roomId: string, ext: string) => `starrynight-board-${roomId.slice(0, 8)}.${ext}`;

export async function exportBoard(
  format: ExportFormat,
  nodes: readonly BoardNode[],
  roomId: string,
  assets: AssetStore,
  onProgress: (fraction: number) => void = () => undefined,
): Promise<ExportFile> {
  const area = boundsOfNodes(nodes, PADDING);
  if (!area) throw new ExportError("The board is empty, so there is nothing to save yet.");

  if (format === "svg") {
    const svg = boardToSvg(nodes, area, { images: await inlineImages(nodes, assets) });
    return { blob: new Blob([svg], { type: "image/svg+xml" }), name: fileName(roomId, "svg") };
  }
  if (format === "png") {
    const canvas = await renderArea(nodes, area, outputSize(area, 2, 4096), assets);
    return { blob: await canvasToBlob(canvas, "image/png"), name: fileName(roomId, "png") };
  }

  const video =
    typeof MediaRecorder === "undefined" ? null : pickVideoType((t) => MediaRecorder.isTypeSupported(t));
  if (!video) throw new ExportError("This browser can't record video. Try Chrome or Safari.");
  const size = outputSize(area, 2, 1280, true);
  const images = await inlineImages(nodes, assets);
  const steps = buildTimeline(nodes);
  const layers: HTMLCanvasElement[] = [];
  for (const s of steps) layers.push(await drawSvg(boardToSvg(s.nodes, area, { background: null, images, ...size }), size.width, size.height));

  const canvas = document.createElement("canvas");
  Object.assign(canvas, size);
  const base = document.createElement("canvas");
  Object.assign(base, size);
  const ctx = canvas.getContext("2d")!;
  const baseCtx = base.getContext("2d")!;
  baseCtx.fillStyle = BOARD_PAPER;
  baseCtx.fillRect(0, 0, size.width, size.height);
  ctx.drawImage(base, 0, 0);

  const recorder = new MediaRecorder(canvas.captureStream(FPS), { mimeType: video.type, videoBitsPerSecond: 6_000_000 });
  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => void (e.data.size && chunks.push(e.data));
  const stopped = new Promise<void>((resolve, reject) => {
    recorder.onstop = () => resolve();
    recorder.onerror = () => reject(new ExportError("Recording the video failed. Try again."));
  });
  recorder.start();

  const total = steps[steps.length - 1]!.endMs + HOLD_MS;
  const t0 = performance.now();
  let baked = 0;
  await new Promise<void>((resolve) => {
    // a timer, not animation frames: those stop when the tab is in the background
    const timer = setInterval(() => {
      const t = performance.now() - t0;
      while (baked < steps.length && t >= steps[baked]!.endMs) baseCtx.drawImage(layers[baked++]!, 0, 0);
      ctx.globalAlpha = 1;
      ctx.drawImage(base, 0, 0);
      const current = steps[baked];
      if (current) {
        ctx.globalAlpha = Math.min(1, Math.max(0, (t - current.startMs) / ((current.endMs - current.startMs) * 0.6)));
        ctx.drawImage(layers[baked]!, 0, 0);
      }
      onProgress(Math.min(1, t / total));
      if (t >= total) {
        clearInterval(timer);
        resolve();
      }
    }, 1000 / FPS);
  });
  recorder.stop();
  await stopped;
  return { blob: new Blob(chunks, { type: video.type.split(";")[0] }), name: fileName(roomId, video.ext) };
}

export function downloadFile(file: ExportFile): void {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(file.blob);
  a.download = file.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}
