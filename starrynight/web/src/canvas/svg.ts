/**
 * Draws board nodes as SVG, without the live canvas. One renderer serves everything that needs
 * a picture of the board: SVG/PNG/video export and the input of the style models (T4.3).
 * Unlike a canvas snapshot it doesn't depend on zoom, on what is currently on screen, or on
 * selection handles and other people's cursors.
 *
 * Shapes match NodeView (Konva): same curve tension, arrow heads, corner radii and text layout.
 */
import type { BoardNode } from "@/contracts/board";
import type { Rect } from "./viewport";

export const BOARD_PAPER = "#ffffff";
const TENSION = 0.4;
const STICKY = { padding: 14, fontSize: 18, lineHeight: 1.3, font: "Arial, Helvetica, sans-serif", ink: "#1e1e24" };

export type MeasureText = (text: string) => number;

export interface SvgOptions {
  /** Paint this colour behind everything; null = transparent. */
  background?: string | null;
  /** Output size in px (defaults to the area's size). */
  width?: number;
  height?: number;
  /** node.src -> data URL. Images without an entry are drawn as an empty frame. */
  images?: ReadonlyMap<string, string>;
  measure?: MeasureText;
}

const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const escapeXml = (s: string) =>
  // control characters are not allowed in XML at all, not even escaped
   
  String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "").replace(/[&<>"']/g, (c) => ESC[c]!);

const n = (v: number) => String(Math.round((Number.isFinite(v) ? v : 0) * 100) / 100);

/** SVG path for a freehand stroke, using the same smoothing as Konva's `tension`. */
export function strokePath(points: readonly number[], tension = TENSION): string {
  const count = Math.floor(points.length / 2);
  if (count === 0) return "";
  const px = (i: number) => points[i * 2]!;
  const py = (i: number) => points[i * 2 + 1]!;
  let d = `M${n(px(0))} ${n(py(0))}`;
  if (count < 3) {
    for (let i = 1; i < count; i++) d += `L${n(px(i))} ${n(py(i))}`;
    return d;
  }
  // control points before and after every inner point
  const before: Array<[number, number]> = [];
  const after: Array<[number, number]> = [];
  for (let i = 1; i < count - 1; i++) {
    const d01 = Math.hypot(px(i) - px(i - 1), py(i) - py(i - 1));
    const d12 = Math.hypot(px(i + 1) - px(i), py(i + 1) - py(i));
    const sum = d01 + d12 || 1;
    const fa = (tension * d01) / sum;
    const fb = (tension * d12) / sum;
    const dx = px(i + 1) - px(i - 1);
    const dy = py(i + 1) - py(i - 1);
    before[i] = [px(i) - fa * dx, py(i) - fa * dy];
    after[i] = [px(i) + fb * dx, py(i) + fb * dy];
  }
  d += `Q${n(before[1]![0])} ${n(before[1]![1])} ${n(px(1))} ${n(py(1))}`;
  for (let i = 2; i < count - 1; i++) {
    const a = after[i - 1]!;
    const b = before[i]!;
    d += `C${n(a[0])} ${n(a[1])} ${n(b[0])} ${n(b[1])} ${n(px(i))} ${n(py(i))}`;
  }
  const last = after[count - 2]!;
  return `${d}Q${n(last[0])} ${n(last[1])} ${n(px(count - 1))} ${n(py(count - 1))}`;
}

let measureCtx: CanvasRenderingContext2D | null | undefined;
/** Real glyph widths in a browser; an average width where there is no canvas. */
const defaultMeasure: MeasureText = (text) => {
  if (measureCtx === undefined && typeof document !== "undefined") {
    measureCtx = document.createElement("canvas").getContext("2d");
    if (measureCtx) measureCtx.font = `${STICKY.fontSize}px ${STICKY.font}`;
  }
  return measureCtx ? measureCtx.measureText(text).width : text.length * STICKY.fontSize * 0.52;
};

/** Break text into lines that fit `maxWidth`; words longer than a line are split. */
export function wrapText(text: string, maxWidth: number, maxLines: number, measure: MeasureText = defaultMeasure): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    let line = "";
    for (const word of paragraph.split(" ")) {
      const candidate = line === "" ? word : `${line} ${word}`;
      if (measure(candidate) <= maxWidth) {
        line = candidate;
        continue;
      }
      if (line !== "") lines.push(line);
      line = word;
      while (line.length > 1 && measure(line) > maxWidth) {
        let cut = line.length - 1;
        while (cut > 1 && measure(line.slice(0, cut)) > maxWidth) cut--;
        lines.push(line.slice(0, cut));
        line = line.slice(cut);
      }
    }
    lines.push(line);
  }
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, Math.max(1, maxLines));
  let last = kept[kept.length - 1]!;
  while (last.length > 0 && measure(`${last}…`) > maxWidth) last = last.slice(0, -1);
  kept[kept.length - 1] = `${last}…`;
  return kept;
}

function nodeBody(node: BoardNode, opts: SvgOptions): string {
  switch (node.type) {
    case "stroke":
      return `<path d="${strokePath(node.points)}" fill="none" stroke="${escapeXml(node.color)}" stroke-width="${n(node.width)}" stroke-linecap="round" stroke-linejoin="round" opacity="${n(node.opacity)}"/>`;
    case "rect":
      return `<rect width="${n(node.width)}" height="${n(node.height)}" rx="4" fill="${escapeXml(node.fill)}" stroke="${escapeXml(node.stroke)}" stroke-width="${n(node.strokeWidth)}"/>`;
    case "ellipse":
      return `<ellipse rx="${n(node.width / 2)}" ry="${n(node.height / 2)}" fill="${escapeXml(node.fill)}" stroke="${escapeXml(node.stroke)}" stroke-width="${n(node.strokeWidth)}"/>`;
    case "arrow": {
      const [x1, y1, x2, y2] = node.points;
      const head = node.strokeWidth * 3 + 6;
      const angle = (Math.atan2(y2 - y1, x2 - x1) * 180) / Math.PI;
      const paint = `stroke="${escapeXml(node.stroke)}" stroke-width="${n(node.strokeWidth)}"`;
      return (
        `<path d="M${n(x1)} ${n(y1)}L${n(x2)} ${n(y2)}" fill="none" ${paint}/>` +
        `<path d="M0 0L${n(-head)} ${n(head / 2)}L${n(-head)} ${n(-head / 2)}Z" fill="${escapeXml(node.stroke)}" ${paint} transform="translate(${n(x2)} ${n(y2)}) rotate(${n(angle)})"/>`
      );
    }
    case "sticky": {
      const lh = STICKY.fontSize * STICKY.lineHeight;
      const maxLines = Math.floor((node.height - STICKY.padding * 2) / lh);
      const lines = node.text ? wrapText(node.text, node.width - STICKY.padding * 2, maxLines, opts.measure) : [];
      const spans = lines
        .map((l, i) => `<tspan x="${STICKY.padding}" y="${n(STICKY.padding + lh * i + lh / 2 + STICKY.fontSize * 0.35)}">${escapeXml(l)}</tspan>`)
        .join("");
      return (
        `<rect width="${n(node.width)}" height="${n(node.height)}" rx="6" fill="${escapeXml(node.color)}"/>` +
        (spans
          ? `<text font-family="${STICKY.font}" font-size="${STICKY.fontSize}" fill="${STICKY.ink}" xml:space="preserve">${spans}</text>`
          : "")
      );
    }
    case "image": {
      const href = opts.images?.get(node.src);
      return href
        ? `<image width="${n(node.width)}" height="${n(node.height)}" preserveAspectRatio="none" href="${escapeXml(href)}"/>`
        : `<rect width="${n(node.width)}" height="${n(node.height)}" fill="#ececf1" stroke="#a3a3ad" stroke-dasharray="6 4"/>`;
    }
    default:
      return ""; // a node type from a newer version of the app
  }
}

function nodeToSvg(node: BoardNode, opts: SvgOptions): string {
  const body = nodeBody(node, opts);
  if (!body) return "";
  let t = `translate(${n(node.x)} ${n(node.y)})`;
  if (node.rotation) t += ` rotate(${n(node.rotation)})`;
  if (node.scaleX !== 1 || node.scaleY !== 1) t += ` scale(${node.scaleX ?? 1} ${node.scaleY ?? 1})`;
  return `<g transform="${t}">${body}</g>`;
}

/** A standalone SVG document showing `area` (world coordinates) of the board. */
export function boardToSvg(nodes: readonly BoardNode[], area: Rect, opts: SvgOptions = {}): string {
  const w = opts.width ?? area.width;
  const h = opts.height ?? area.height;
  const background = opts.background === undefined ? BOARD_PAPER : opts.background;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${n(w)}" height="${n(h)}" viewBox="${n(area.x)} ${n(area.y)} ${n(area.width)} ${n(area.height)}" preserveAspectRatio="none">` +
    (background
      ? `<rect x="${n(area.x)}" y="${n(area.y)}" width="${n(area.width)}" height="${n(area.height)}" fill="${escapeXml(background)}"/>`
      : "") +
    nodes.map((node) => nodeToSvg(node, opts)).join("") +
    `</svg>`
  );
}
