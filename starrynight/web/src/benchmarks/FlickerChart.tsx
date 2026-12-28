import { FLICKER_TARGET_PCT, type FlickerRow } from "./results";

/** Flicker reduction per style, with the plan's 35% goal as a reference line. */
export function FlickerChart({ rows }: { rows: FlickerRow[] }) {
  const max = Math.max(50, Math.ceil(Math.max(...rows.map((r) => r.reductionPct)) / 10) * 10);
  const at = (v: number) => `${(Math.max(0, v) / max) * 100}%`;
  return (
    <div className="flicker grid grid-cols-[minmax(7rem,max-content)_1fr] gap-x-3 text-sm">
      <span />
      <div className="relative h-6 text-xs text-muted">
        <span className="absolute -translate-x-1/2 whitespace-nowrap" style={{ left: at(FLICKER_TARGET_PCT) }}>
          Goal {FLICKER_TARGET_PCT}%
        </span>
      </div>
      {rows.map((r) => (
        <div key={r.method} className="group contents">
          <span className="self-center py-1.5 text-right">{r.method}</span>
          <div
            className="relative flex items-center"
            tabIndex={0}
            aria-label={`${r.method}: ${r.reductionPct.toFixed(1)}% less flicker`}
          >
            <span className="flicker-bar block h-4 rounded-r" style={{ width: at(r.reductionPct) }} />
            <span className="ml-1.5 bg-surface tabular-nums">{r.reductionPct.toFixed(0)}%</span>
            <span aria-hidden className="absolute inset-y-0 border-l border-dashed border-foreground/60" style={{ left: at(FLICKER_TARGET_PCT) }} />
            <span
              role="tooltip"
              className="pointer-events-none absolute left-2 top-full z-10 hidden whitespace-nowrap rounded-md border border-border bg-surface px-2 py-1 text-xs shadow group-focus-within:block group-hover:block"
            >
              Flicker {r.perFrame?.toFixed(1) ?? "?"} → {r.stabilized?.toFixed(1) ?? "?"}
              {r.sharpnessPct !== null && ` · ${r.sharpnessPct.toFixed(0)}% of sharpness kept`}
            </span>
          </div>
        </div>
      ))}
    </div>
  );
}
