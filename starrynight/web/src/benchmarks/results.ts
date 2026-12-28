/**
 * Reads the evaluation results in backend/evaluation/results for the dashboard (T5.2).
 * The newest run of each kind wins, so committing a new run and rebuilding updates the page.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ONNX_MODELS, isStyleId } from "@/contracts/styles";

/** The plan's goal for temporal consistency (TC-INT-01). */
export const FLICKER_TARGET_PCT = 35;

type Json = Record<string, unknown>;
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const list = (v: unknown): Json[] => (Array.isArray(v) ? v.filter((x): x is Json => !!x && typeof x === "object") : []);
const mean = (values: Array<number | null>): number | null => {
  const known = values.filter((v): v is number => v !== null);
  return known.length ? known.reduce((a, b) => a + b, 0) / known.length : null;
};

export interface FlickerRow {
  method: string;
  perFrame: number | null;
  stabilized: number | null;
  reductionPct: number;
  sharpnessPct: number | null;
}
export interface Temporal {
  run: string;
  device: string;
  clips: string[];
  rows: FlickerRow[];
  reductionPct: number | null;
  sharpnessPct: number | null;
  /** The stronger setting that passes the target by blurring. */
  blend: { reductionPct: number | null; sharpnessPct: number | null } | null;
  /** Methods left out because their output is not a real picture. */
  excluded: string[];
}
export interface LiveRow {
  size: string;
  fps: number | null;
  latencyMs: number | null;
  latencyP95Ms: number | null;
}
export interface QualityRow {
  method: string;
  fps: number | null;
  psnr: number | null;
  mae: number | null;
  lpips: number | null;
}
export interface Benchmarks {
  temporal: Temporal | null;
  live: { run: string; rows: LiveRow[] } | null;
  adain: { run: string; device: string; rows: Array<QualityRow & { styleDistance: number | null }> } | null;
  image: { run: string; device: string; rows: QualityRow[] } | null;
}

export function styleLabel(raw: string): string {
  const id = raw.trim();
  return isStyleId(id) ? ONNX_MODELS[id].label : id;
}

/** "TransformerNet · wave" → "Great Wave"; "AdaIN · wave" → "Great Wave (AdaIN)". */
export function methodLabel(method: string): string {
  const [family, style] = method.split("·").map((p) => p.trim());
  if (!style) return method;
  return family === "AdaIN" ? `${styleLabel(style)} (AdaIN)` : styleLabel(style);
}

export function parseTemporal(run: string, data: Json): Temporal | null {
  const rows = list(data.rows);
  const isDefault = (r: Json) => str(r.mode).includes("default");
  const isPerFrame = (r: Json) => str(r.mode) === "per-frame";
  const isBlend = (r: Json) => str(r.mode).includes("full-frame blend");
  const excluded = [...new Set(rows.filter((r) => /degenerate/i.test(str(r.note))).map((r) => str(r.method)))];
  const usable = rows.filter((r) => !excluded.includes(str(r.method)));
  const out: FlickerRow[] = [];
  for (const method of [...new Set(usable.filter(isDefault).map((r) => str(r.method)))]) {
    const of = (pick: (r: Json) => boolean) => usable.filter((r) => str(r.method) === method && pick(r));
    const reductionPct = mean(of(isDefault).map((r) => num(r.twe_reduction_pct)));
    if (reductionPct === null) continue;
    out.push({
      method: methodLabel(method),
      perFrame: mean(of(isPerFrame).map((r) => num(r.twe))),
      stabilized: mean(of(isDefault).map((r) => num(r.twe))),
      reductionPct,
      sharpnessPct: mean(of(isDefault).map((r) => num(r.sharpness_pct))),
    });
  }
  if (out.length === 0) return null;
  const blend = usable.filter(isBlend);
  const summary = (data.summary ?? {}) as Json;
  return {
    run,
    device: str(summary.device) || "unknown",
    clips: Array.isArray(summary.clips) ? summary.clips.map(String) : [],
    rows: out.sort((a, b) => b.reductionPct - a.reductionPct),
    // average over methods and clips, as in the evaluation report
    reductionPct: mean(usable.filter(isDefault).map((r) => num(r.twe_reduction_pct))),
    sharpnessPct: mean(usable.filter(isDefault).map((r) => num(r.sharpness_pct))),
    blend: blend.length
      ? { reductionPct: mean(blend.map((r) => num(r.twe_reduction_pct))), sharpnessPct: mean(blend.map((r) => num(r.sharpness_pct))) }
      : null,
    excluded,
  };
}

export function parseLive(run: string, data: Json): Benchmarks["live"] {
  const rows = list(data.rows)
    .filter((r) => str(r.mode).startsWith("live"))
    .map((r) => ({
      size: typeof r.max_side === "number" ? `${r.max_side} px` : `Adaptive${num(r.final_side) ? ` (settled at ${num(r.final_side)} px)` : ""}`,
      fps: num(r.fps_out),
      latencyMs: num(r.latency_ms_p50),
      latencyP95Ms: num(r.latency_ms_p95),
    }));
  return rows.length ? { run, rows } : null;
}

export function parseAdain(run: string, data: Json): Benchmarks["adain"] {
  const summary = (data.summary ?? {}) as Record<string, Json | undefined>;
  const rows = [
    ["One model per style", summary.fixed],
    ["Any style picture (AdaIN)", summary.adain],
  ].flatMap(([method, s]) => {
    if (!s || typeof s !== "object") return [];
    const v = s as Json;
    return [{ method: method as string, fps: num(v.fps), psnr: num(v.psnr), mae: num(v.mae), lpips: num(v.lpips), styleDistance: num(v.style_distance) }];
  });
  return rows.length ? { run, device: str(data.device) || "unknown", rows } : null;
}

/** GP1 image results. Its temporal numbers are not used: that metric had a bug (docs/TEMPORAL.md). */
export function parseImage(run: string, data: Json): Benchmarks["image"] {
  const images = list(data.results).filter((r) => str(r.mode) === "Image");
  const rows = images.map((r) => ({
    method: styleLabel(str(r.notes).replace(/^Style:\s*/, "")),
    fps: num(r.fps),
    psnr: num(r.psnr),
    mae: num(r.mae),
    lpips: num(r.lpips),
  }));
  return rows.length ? { run, device: str(images[0]!.device) || "unknown", rows } : null;
}

/** "temporal_20261027_090100" → "2026-10-27". */
export function runDate(run: string): string {
  const m = /(\d{4})(\d{2})(\d{2})_\d{6}/.exec(run);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : run;
}

function newest<T>(dir: string, pattern: RegExp, parse: (run: string, data: Json) => T | null): T | null {
  // names end in a timestamp, so they sort by date
  for (const name of readdirSync(dir).filter((f) => pattern.test(f)).sort().reverse()) {
    try {
      const file = name.endsWith(".json") ? join(dir, name) : join(dir, name, "results.json");
      const parsed = parse(name.replace(/\.json$/, ""), JSON.parse(readFileSync(file, "utf8")) as Json);
      if (parsed) return parsed;
    } catch {
      // incomplete run: use the one before it
    }
  }
  return null;
}

export function loadBenchmarks(dir = join(process.cwd(), "..", "backend", "evaluation", "results")): Benchmarks {
  if (!existsSync(dir)) return { temporal: null, live: null, adain: null, image: null };
  return {
    temporal: newest(dir, /^temporal_\d/, parseTemporal),
    live: newest(dir, /^live_\d/, parseLive),
    adain: newest(dir, /^adain_\d/, parseAdain),
    image: newest(dir, /^results_\d.*\.json$/, parseImage),
  };
}
