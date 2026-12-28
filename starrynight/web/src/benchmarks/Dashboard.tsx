import { FlickerChart } from "./FlickerChart";
import { FLICKER_TARGET_PCT, runDate, type Benchmarks } from "./results";

const fmt = (v: number | null, digits = 1, unit = "") => (v === null ? "Not measured" : `${v.toFixed(digits)}${unit}`);

function Table({ caption, head, rows }: { caption: string; head: string[]; rows: string[][] }) {
  return (
    <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={caption}>
      <table className="w-full text-left text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead className="text-muted">
          <tr>
            {head.map((h, i) => (
              <th key={h} scope="col" className={`border-b border-border py-2 pr-4 font-normal ${i ? "text-right" : ""}`}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r[0]} className="border-b border-border last:border-0">
              {r.map((c, i) =>
                i === 0 ? (
                  <th key={i} scope="row" className="py-2 pr-4 font-normal">
                    {c}
                  </th>
                ) : (
                  <td key={i} className="py-2 pr-4 text-right tabular-nums">
                    {c}
                  </td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Stat({ value, label, note }: { value: string; label: string; note?: string }) {
  return (
    <div className="flex flex-col gap-1 rounded-xl border border-border bg-surface p-4">
      <dt className="text-sm text-muted">{label}</dt>
      <dd className="text-3xl font-semibold">{value}</dd>
      {note && <dd className="text-sm text-muted">{note}</dd>}
    </div>
  );
}

const section = "flex flex-col gap-4 rounded-xl border border-border bg-surface p-6";

export function Dashboard({ data }: { data: Benchmarks }) {
  const { temporal, live, adain, image } = data;
  if (!temporal && !live && !adain && !image) {
    return <p className="text-muted">No results yet. Run a script from backend/scripts, commit the results folder and rebuild.</p>;
  }
  const bestLive = live?.rows.reduce((a, b) => ((b.fps ?? 0) > (a.fps ?? 0) ? b : a));
  const gap = temporal?.reductionPct != null ? temporal.reductionPct - FLICKER_TARGET_PCT : null;

  return (
    <div className="flex flex-col gap-6">
      <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {temporal && (
          <>
            <Stat
              value={fmt(temporal.reductionPct, 0, "%")}
              label="Less flicker in video"
              note={gap === null ? undefined : gap >= 0 ? `Goal of ${FLICKER_TARGET_PCT}% reached` : `Goal is ${FLICKER_TARGET_PCT}%, not reached yet`}
            />
            <Stat value={fmt(temporal.sharpnessPct, 0, "%")} label="Sharpness kept" note="Compared with no stabilization" />
          </>
        )}
        {bestLive && (
          <>
            <Stat value={fmt(bestLive.fps, 1, " fps")} label="Live camera, fastest setting" note={bestLive.size} />
            <Stat value={fmt(bestLive.latencyMs, 0, " ms")} label="Live camera delay" note="Median, at that setting" />
          </>
        )}
      </dl>

      {temporal && (
        <section className={section} aria-labelledby="flicker">
          <div>
            <h2 id="flicker" className="text-lg font-medium">
              Flicker reduction by style
            </h2>
            <p className="text-sm text-muted">
              Drop in temporal warping error with stabilization on, average of {temporal.clips.length || "all"} clips. Run {runDate(temporal.run)} on{" "}
              {temporal.device.toUpperCase()}.
            </p>
          </div>
          <FlickerChart rows={temporal.rows} />
          {temporal.blend && (
            <p className="max-w-prose text-sm">
              Blending whole frames instead reaches {fmt(temporal.blend.reductionPct, 0, "%")}, but keeps only{" "}
              {fmt(temporal.blend.sharpnessPct, 0, "%")} of the sharpness: it lowers flicker by blurring, so it is not used.
            </p>
          )}
          {temporal.excluded.length > 0 && (
            <p className="max-w-prose text-sm text-muted">Left out: {temporal.excluded.join(", ")}, because its output is almost plain grey, so its score means nothing.</p>
          )}
          <details>
            <summary className="cursor-pointer text-sm underline">Show the numbers</summary>
            <Table
              caption="Flicker by style"
              head={["Style", "Error, off", "Error, on", "Reduction", "Sharpness kept"]}
              rows={temporal.rows.map((r) => [r.method, fmt(r.perFrame, 2), fmt(r.stabilized, 2), fmt(r.reductionPct, 1, "%"), fmt(r.sharpnessPct, 0, "%")])}
            />
          </details>
        </section>
      )}

      {live && (
        <section className={section} aria-labelledby="live">
          <h2 id="live" className="text-lg font-medium">
            Live camera streaming
          </h2>
          <Table
            caption="Live camera streaming"
            head={["Picture size", "Frames per second", "Median delay", "95% within"]}
            rows={live.rows.map((r) => [r.size, fmt(r.fps), fmt(r.latencyMs, 0, " ms"), fmt(r.latencyP95Ms, 0, " ms")])}
          />
          <p className="text-sm text-muted">Run {runDate(live.run)}.</p>
        </section>
      )}

      {adain && (
        <section className={section} aria-labelledby="adain">
          <h2 id="adain" className="text-lg font-medium">
            Fixed styles and custom styles
          </h2>
          <Table
            caption="Fixed styles and custom styles"
            head={["Method", "Frames per second", "PSNR (dB)", "MAE", "Style distance"]}
            rows={adain.rows.map((r) => [r.method, fmt(r.fps), fmt(r.psnr), fmt(r.mae), fmt(r.styleDistance)])}
          />
          <p className="text-sm text-muted">
            PSNR and MAE compare the result with the original photo. Lower style distance is closer to the painting. Run {runDate(adain.run)} on{" "}
            {adain.device.toUpperCase()}.
          </p>
        </section>
      )}

      {image && (
        <section className={section} aria-labelledby="image">
          <h2 id="image" className="text-lg font-medium">
            Single pictures by style
          </h2>
          <Table
            caption="Single pictures by style"
            head={["Style", "Frames per second", "PSNR (dB)", "MAE", "LPIPS"]}
            rows={image.rows.map((r) => [r.method, fmt(r.fps), fmt(r.psnr), fmt(r.mae), fmt(r.lpips, 2)])}
          />
          <p className="text-sm text-muted">
            Run {runDate(image.run)} on {image.device.toUpperCase()}.
          </p>
        </section>
      )}
    </div>
  );
}
