"use client";

/**
 * Style part of the board (T4.3). The preview, with its before/after slider, is only visible to
 * the person making it. "Add to board" shares the result with everyone.
 */
import { useEffect, useRef, useState } from "react";
import type { BoardConnection } from "@/collab/useBoard";
import { panel, picked, quiet, strong } from "./chrome";
import type { StyleId } from "@/contracts/styles";
import { resultToCanvas, StyleClient } from "@/ml/styleClient";
import { encodeForStore, type AssetStore } from "./assets";
import { canvasToBlob } from "./raster";
import { commitRegion, mixStrength, REGION_STYLES, styleRegion, type StyledRegion, type StyleTelemetry } from "./regionStyle";
import { worldToScreen, type Rect, type Viewport } from "./viewport";

let shared: StyleClient | null = null;
/** One worker per page: loading a model twice would double its memory. */
function defaultClient(): StyleClient {
  // built by scripts/build-studio.mjs, together with the ONNX runtime files it loads
  shared ??= new StyleClient(new Worker("/studio/style-preview-worker.js", { type: "module", name: "style-preview-worker" }));
  return shared;
}

export interface StylePanelProps {
  board: BoardConnection;
  region: Rect;
  viewport: Viewport;
  assets: AssetStore;
  onClose: () => void;
  onCommitted: (id: string) => void;
  onTelemetry?: (t: StyleTelemetry) => void;
  getClient?: () => StyleClient;
}

type Status = { kind: "idle" } | { kind: "working" } | { kind: "saving" } | { kind: "error"; message: string };

export function StylePanel({ board, region, viewport, assets, onClose, onCommitted, onTelemetry, getClient = defaultClient }: StylePanelProps) {
  const [styleId, setStyleId] = useState<StyleId | null>(null);
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const [styled, setStyled] = useState<StyledRegion | null>(null);
  const [split, setSplit] = useState(50);
  const [strength, setStrength] = useState(100);
  const beforeRef = useRef<HTMLCanvasElement>(null);
  const afterRef = useRef<HTMLCanvasElement>(null);
  const request = useRef(0);

  useEffect(() => () => void request.current++, []); // ignore results that arrive after closing

  const run = async (id: StyleId) => {
    const mine = ++request.current;
    setStyleId(id);
    setStatus({ kind: "working" });
    try {
      const out = await styleRegion(board.nodes, region, id, getClient(), assets);
      if (mine !== request.current) return;
      setStyled(out);
      setStatus({ kind: "idle" });
      onTelemetry?.({
        styleId: id,
        backend: out.result.ep,
        width: out.result.width,
        height: out.result.height,
        latencyMs: out.result.timings.totalMs,
      });
    } catch (err) {
      if (mine !== request.current) return;
      setStyled(null);
      setStatus({ kind: "error", message: err instanceof Error ? err.message : "Styling failed. Try again." });
    }
  };

  useEffect(() => {
    if (!styled || !beforeRef.current || !afterRef.current) return;
    const { before, result } = styled;
    beforeRef.current.width = before.width;
    beforeRef.current.height = before.height;
    beforeRef.current.getContext("2d")?.drawImage(before, 0, 0);
    mixStrength(before, resultToCanvas(result, document.createElement("canvas")), strength / 100, afterRef.current);
  }, [styled, strength]);

  const commit = async () => {
    if (!styled || !styleId || !afterRef.current) return;
    setStatus({ kind: "saving" });
    try {
      const { blob, width, height } = await encodeForStore(afterRef.current, assets, canvasToBlob);
      const asset = await assets.save(blob, width, height);
      onCommitted(commitRegion(board.doc, region, styleId, asset, board.nodes, board.identity.id));
    } catch (err) {
      setStatus({ kind: "error", message: err instanceof Error ? err.message : "Saving failed. Try again." });
    }
  };

  const tl = worldToScreen(viewport, region);
  const box = { left: tl.x, top: tl.y, width: region.width * viewport.scale, height: region.height * viewport.scale };
  const busy = status.kind === "working" || status.kind === "saving";

  return (
    <>
      <div className="absolute z-[5] outline-2 outline-dashed outline-chrome-accent" style={box} data-testid="style-region">
        {styled && (
          <>
            <canvas ref={beforeRef} className="absolute inset-0 h-full w-full" />
            <canvas ref={afterRef} className="absolute inset-0 h-full w-full" style={{ clipPath: `inset(0 0 0 ${split}%)` }} />
            <div className="pointer-events-none absolute inset-y-0 w-0.5 -translate-x-1/2 bg-chrome-accent" style={{ left: `${split}%` }}>
              <span className="absolute left-1/2 top-1/2 flex h-7 w-7 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-white bg-chrome-accent text-xs text-white shadow">
                ↔
              </span>
            </div>
            <span className="pointer-events-none absolute left-1 top-1 rounded bg-chrome px-2 py-0.5 text-xs text-white">Before</span>
            <span className="pointer-events-none absolute right-1 top-1 rounded bg-chrome px-2 py-0.5 text-xs text-white">After</span>
            <input
              type="range"
              min={0}
              max={100}
              value={split}
              onChange={(e) => setSplit(Number(e.target.value))}
              aria-label="Compare before and after"
              aria-valuetext={`${split}% before, ${100 - split}% after`}
              className="absolute inset-0 h-full w-full cursor-ew-resize opacity-0"
            />
          </>
        )}
      </div>

      <section
        aria-label="Style this area"
        className={`${panel} absolute inset-x-2 bottom-[4.5rem] z-20 flex max-h-[60dvh] flex-col gap-4 overflow-y-auto p-4 text-sm sm:inset-x-auto sm:bottom-auto sm:right-4 sm:top-20 sm:max-h-[calc(100dvh-10rem)] sm:w-[264px]`}
      >
        <h2 className="text-base font-semibold">Style this area</h2>
        <div className="grid grid-cols-2 gap-1">
          {REGION_STYLES.map((m) => (
            <button
              key={m.id}
              type="button"
              aria-pressed={styleId === m.id}
              disabled={busy}
              className={`${picked(styleId === m.id)} h-11 px-3 text-left font-medium ${styleId === m.id ? "" : "bg-chrome-2"}`}
              onClick={() => void run(m.id)}
            >
              {m.label}
            </button>
          ))}
        </div>
        <label className="flex flex-col gap-2 text-chrome-muted">
          <span>Strength: {strength}%</span>
          <input type="range" className="accent-[#a78bfa]" min={0} max={100} step={5} value={strength} disabled={!styled} onChange={(e) => setStrength(Number(e.target.value))} />
        </label>
        <p role="status" className={status.kind === "error" ? "text-[#fbbf24]" : "text-chrome-muted"} data-testid="style-status">
          {status.kind === "working"
            ? "Styling… the first use of a style takes longer."
            : status.kind === "saving"
              ? "Adding to the board…"
              : status.kind === "error"
                ? status.message
                : styled
                  ? `${Math.round(styled.result.timings.inferMs)} ms on ${styled.result.ep.toUpperCase()}. Drag across the picture to compare.`
                  : "Pick a style. Only you see the preview."}
        </p>
        <div className="flex gap-2">
          <button type="button" className={`${strong} h-11 flex-1`} disabled={!styled || busy} onClick={() => void commit()}>
            Add to board
          </button>
          <button type="button" className={`${quiet} h-11`} onClick={onClose}>
            Cancel
          </button>
        </div>
      </section>
    </>
  );
}
