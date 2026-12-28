/** Styling part of the board (T4.3, spec §9): board area → style model → before/after → image node. */
import type { BoardNode } from "@/contracts/board";
import { ONNX_MODELS, type StyleId } from "@/contracts/styles";
import { WASM_MAX_SIDE, type ExecutionProvider } from "@/contracts/worker";
import { addNode } from "@/collab/schema";
import type { StyleClient, StyleResult } from "@/ml/styleClient";
import type * as Y from "yjs";
import type { AssetStore, SavedAsset } from "./assets";
import { nodesIn, outputSize, renderArea } from "./raster";
import type { Rect } from "./viewport";

/** The one-click styles. AdaIN is left out: it needs a style picture as well. */
export const REGION_STYLES = Object.values(ONNX_MODELS).filter((m) => m.kind === "fixed");
export const MIN_REGION = 24;
export const REGION_MAX_SIDE = 512;

export interface StyledRegion {
  before: HTMLCanvasElement;
  result: StyleResult;
}

export async function styleRegion(
  nodes: readonly BoardNode[],
  region: Rect,
  styleId: StyleId,
  client: Pick<StyleClient, "init" | "stylizeSource">,
  assets: AssetStore,
): Promise<StyledRegion> {
  if (nodesIn(nodes, region).length === 0) throw new Error("There is nothing in this area. Draw something first, or pick another area.");
  const ep = await client.init(styleId);
  const maxSide = ep === "wasm" ? WASM_MAX_SIDE : REGION_MAX_SIDE; // slower without a GPU
  // draw at up to 2x so small areas still give the model some detail
  const before = await renderArea(nodes, region, outputSize(region, 2, 1024), assets);
  const result = await client.stylizeSource(styleId, before, before.width, before.height, maxSide);
  return { before, result };
}

/** Mix the styled pixels over the original: strength 0 = original, 1 = fully styled. */
export function mixStrength(before: HTMLCanvasElement, styled: HTMLCanvasElement, strength: number, out: HTMLCanvasElement) {
  out.width = before.width;
  out.height = before.height;
  const ctx = out.getContext("2d");
  if (!ctx) return;
  ctx.drawImage(before, 0, 0);
  ctx.globalAlpha = Math.min(1, Math.max(0, strength));
  ctx.drawImage(styled, 0, 0, out.width, out.height);
  ctx.globalAlpha = 1;
}

/** Add the styled picture on top of the area it came from, for everyone. The originals stay underneath. */
export function commitRegion(
  doc: Y.Doc,
  region: Rect,
  styleId: StyleId,
  asset: SavedAsset,
  nodes: readonly BoardNode[],
  createdBy: string,
): string {
  return addNode(doc, {
    type: "image",
    x: region.x,
    y: region.y,
    width: region.width,
    height: region.height,
    rotation: 0,
    scaleX: 1,
    scaleY: 1,
    src: asset.src,
    assetId: asset.assetId,
    styleId,
    sourceNodeIds: nodesIn(nodes, region).map((x) => x.id),
    createdBy,
  });
}

export interface StyleTelemetry {
  styleId: StyleId;
  backend: ExecutionProvider;
  width: number;
  height: number;
  latencyMs: number;
}
