import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Dashboard } from "./Dashboard";
import { loadBenchmarks, methodLabel, parseLive, parseTemporal, runDate } from "./results";

afterEach(cleanup);
const row = (method: string, mode: string, twe: number, cut: number | null, sharp: number | null = null, note = "") => ({ clip: "pan", method, mode, twe, twe_reduction_pct: cut, sharpness_pct: sharp, note });
const DEFAULT = "stabilized (detail-preserving, default)";

describe("results", () => {
  it("names styles and dates", () => {
    expect(methodLabel("TransformerNet · wave")).toBe("Great Wave");
    expect(methodLabel("AdaIN · wave")).toBe("Great Wave (AdaIN)");
    expect(methodLabel("Something else")).toBe("Something else");
    expect(runDate("temporal_20261027_090100")).toBe("2026-10-27");
    expect(runDate("odd")).toBe("odd");
  });

  it("averages the default mode over clips and leaves out broken checkpoints", () => {
    const t = parseTemporal("temporal_1", {
      summary: { device: "cuda", clips: ["pan", "zoom"] },
      rows: [
        row("TransformerNet · wave", "per-frame", 10, null),
        row("TransformerNet · wave", DEFAULT, 8, 20, 90),
        row("TransformerNet · wave", DEFAULT, 6, 40, 92),
        row("TransformerNet · wave", "stabilized (full-frame blend)", 4, 60, 40),
        row("ReCoNet", DEFAULT, 0.04, 99, 100, "DEGENERATE checkpoint"),
      ],
    })!;
    expect(t).toMatchObject({ device: "cuda", reductionPct: 30, sharpnessPct: 91, excluded: ["ReCoNet"], blend: { reductionPct: 60, sharpnessPct: 40 } });
    expect(t.rows).toEqual([{ method: "Great Wave", perFrame: 10, stabilized: 7, reductionPct: 30, sharpnessPct: 91 }]);
    expect(parseTemporal("x", { rows: "nope" })).toBeNull();
    expect(parseLive("x", {})).toBeNull();
  });

  it("matches the figures in docs/TEMPORAL.md for the repo's own results", () => {
    const b = loadBenchmarks(join(process.cwd(), "..", "backend", "evaluation", "results"));
    expect(b.temporal!.rows.length).toBeGreaterThanOrEqual(9);
    // TC-INT-01: at least 35% less flicker than styling every frame alone, and not by blurring
    expect(b.temporal!.reductionPct).toBeGreaterThanOrEqual(35);
    expect(b.temporal!.sharpnessPct).toBeGreaterThanOrEqual(85);
    for (const row of b.temporal!.rows) expect(row.reductionPct, row.method).toBeGreaterThanOrEqual(35);
    if (b.temporal!.run === "temporal_20261228_184240") {
      expect(b.temporal!.reductionPct).toBeCloseTo(60.8, 0);
      expect(b.temporal!.sharpnessPct).toBeCloseTo(92.6, 0);
    }
    expect([b.live, b.adain, b.image].every(Boolean)).toBe(true);
  });

  it("uses the newest complete run", () => {
    const dir = mkdtempSync(join(tmpdir(), "bench-"));
    for (const [name, body] of [
      ["live_20260101_000000", JSON.stringify({ rows: [{ mode: "live WebRTC", max_side: 160, fps_out: 9 }] })],
      ["live_20260201_000000", "{ broken"],
    ] as const) {
      mkdirSync(join(dir, name));
      writeFileSync(join(dir, name, "results.json"), body);
    }
    expect(loadBenchmarks(dir).live!.run).toBe("live_20260101_000000");
    expect(loadBenchmarks(join(dir, "missing")).live).toBeNull();
  });
});

describe("Dashboard", () => {
  const temporal = (reduction: number) => parseTemporal("temporal_20261027_090100", { rows: [row("TransformerNet · wave", DEFAULT, 7, reduction, 91)] });
  it("says plainly when the goal is not reached, and when it is", () => {
    const rest = { live: null, adain: null, image: null };
    const { rerender } = render(<Dashboard data={{ temporal: temporal(29), ...rest }} />);
    expect(screen.getByText("Goal is 35%, not reached yet")).toBeTruthy();
    rerender(<Dashboard data={{ temporal: temporal(36), ...rest }} />);
    expect(screen.getByText("Goal of 35% reached")).toBeTruthy();
  });
  it("handles missing results", () => {
    render(<Dashboard data={{ temporal: null, live: null, adain: null, image: null }} />);
    expect(screen.getByText(/No results yet/)).toBeTruthy();
  });
  it("renders the repo's results", () => {
    render(<Dashboard data={loadBenchmarks(join(process.cwd(), "..", "backend", "evaluation", "results"))} />);
    expect(screen.getByText("Live camera streaming", { selector: "h2" })).toBeTruthy();
    expect(screen.queryByText("NaN")).toBeNull();
  });
});
