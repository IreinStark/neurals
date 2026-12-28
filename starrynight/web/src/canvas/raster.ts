/** Turns board areas into canvases (browser only; the drawing itself is in svg.ts). */
import type { BoardNode, ImageNode } from "@/contracts/board";
import type { AssetStore } from "./assets";
import { getNodeBounds } from "./spatial";
import { boardToSvg, type SvgOptions } from "./svg";
import { rectsIntersect, type Rect } from "./viewport";

export function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("The picture could not be drawn."));
    img.src = src;
  });
}

export const nodesIn = (nodes: readonly BoardNode[], area: Rect) =>
  nodes.filter((node) => rectsIntersect(getNodeBounds(node), area));

/** Union of the nodes' bounds plus `pad`, or null when there are none. */
export function boundsOfNodes(nodes: readonly BoardNode[], pad = 0): Rect | null {
  if (nodes.length === 0) return null;
  const all = nodes.map(getNodeBounds);
  const x = Math.min(...all.map((b) => b.x)) - pad;
  const y = Math.min(...all.map((b) => b.y)) - pad;
  return {
    x,
    y,
    width: Math.max(...all.map((b) => b.x + b.width)) + pad - x,
    height: Math.max(...all.map((b) => b.y + b.height)) + pad - y,
  };
}

/** Output pixels for an area: `scale` px per world unit, capped at `maxSide`, never below 1 px. */
export function outputSize(area: Rect, scale: number, maxSide: number, even = false): { width: number; height: number } {
  const s = Math.min(scale, maxSide / Math.max(area.width, area.height));
  const fit = (v: number) => (even ? Math.max(2, Math.round((v * s) / 2) * 2) : Math.max(1, Math.round(v * s)));
  return { width: fit(area.width), height: fit(area.height) };
}

/** Data URLs for every picture used by `nodes`. A picture that can't be loaded is left out. */
export async function inlineImages(nodes: readonly BoardNode[], assets: AssetStore): Promise<Map<string, string>> {
  const srcs = [...new Set(nodes.filter((x): x is ImageNode => x.type === "image").map((x) => x.src))];
  const out = new Map<string, string>();
  await Promise.all(
    srcs.map(async (src) => {
      try {
        out.set(src, await assets.toDataUrl(src));
      } catch {
        // drawn as an empty frame
      }
    }),
  );
  return out;
}

export async function drawSvg(svg: string, width: number, height: number): Promise<HTMLCanvasElement> {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("This browser can't draw the board.");
  ctx.drawImage(await loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`), 0, 0, width, height);
  return canvas;
}

export async function renderArea(
  nodes: readonly BoardNode[],
  area: Rect,
  size: { width: number; height: number },
  assets: AssetStore,
  opts: SvgOptions = {},
): Promise<HTMLCanvasElement> {
  const visible = nodesIn(nodes, area);
  const images = await inlineImages(visible, assets);
  return drawSvg(boardToSvg(visible, area, { ...opts, images, ...size }), size.width, size.height);
}

export function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("The picture could not be saved."))), type, quality),
  );
}
