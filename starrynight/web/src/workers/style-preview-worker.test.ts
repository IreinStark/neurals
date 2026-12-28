import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FromWorker, ToWorker } from "@/contracts/worker";

const ort = vi.hoisted(() => ({
  create: vi.fn(),
  released: [] as string[],
  feeds: [] as Array<Record<string, { dims: number[]; data: Float32Array }>>,
}));
vi.mock("onnxruntime-web/all", () => ({
  env: { wasm: {}, logLevel: "" },
  Tensor: class {
    constructor(
      readonly type: string,
      readonly data: Float32Array,
      readonly dims: number[],
    ) {}
  },
  InferenceSession: { create: ort.create },
}));

const out: FromWorker[] = [];
let modelStatus = 200;
const scope = globalThis as unknown as { onmessage: (e: { data: ToWorker }) => void };
const send = (data: ToWorker) => scope.onmessage({ data });
const reply = (reqId: string) => vi.waitFor(() => out.find((m) => m.reqId === reqId) ?? Promise.reject(new Error("no reply yet")));
const pixels = (w: number, h: number) => new Uint8ClampedArray(w * h * 4).fill(100).buffer;

beforeEach(async () => {
  vi.resetModules();
  out.length = 0;
  ort.feeds.length = 0;
  ort.released.length = 0;
  modelStatus = 200;
  ort.create.mockReset().mockImplementation(async (_m: unknown, o: { executionProviders: string[] }) => ({
    run: async (feeds: Record<string, { dims: number[]; data: Float32Array }>) => {
      ort.feeds.push(feeds);
      const input = Object.values(feeds)[0]!;
      return { output: { dims: input.dims, getData: async () => input.data.map((v) => v * 2), dispose: () => undefined } };
    },
    release: async () => void ort.released.push(o.executionProviders[0]!),
  }));
  vi.stubGlobal("postMessage", (m: FromWorker) => out.push(m));
  vi.stubGlobal("fetch", async () => ({ ok: modelStatus === 200, arrayBuffer: async () => new ArrayBuffer(8) }));
  await import("./style-preview-worker");
});

describe("style-preview-worker", () => {
  it("loads a model once and says which backend runs it", async () => {
    send({ type: "init", reqId: "1", styleId: "wave", modelUrl: "/w.onnx" });
    expect(await reply("1")).toMatchObject({ type: "ready", ep: "wasm" });
    send({ type: "init", reqId: "2", styleId: "wave", modelUrl: "/w.onnx" });
    await reply("2");
    expect(ort.create).toHaveBeenCalledOnce();
  });

  it("falls back to the next backend when one can't load the model (risk R4)", async () => {
    Object.defineProperty(navigator, "gpu", { value: {}, configurable: true });
    ort.create.mockRejectedValueOnce(new Error("no adapter"));
    send({ type: "init", reqId: "1", styleId: "wave", modelUrl: "/w.onnx" });
    expect(await reply("1")).toMatchObject({ type: "ready", ep: "wasm" });
    expect(ort.create.mock.calls.map((c) => (c[1] as { executionProviders: string[] }).executionProviders[0])).toEqual(["webgpu", "wasm"]);
    delete (navigator as unknown as Record<string, unknown>).gpu;
  });

  it("reports a missing model and a model no backend can load", async () => {
    modelStatus = 404;
    send({ type: "init", reqId: "1", styleId: "wave", modelUrl: "/w.onnx" });
    expect(await reply("1")).toMatchObject({ type: "error", code: "model_missing" });
    modelStatus = 200;
    ort.create.mockRejectedValue(new Error("bad model"));
    send({ type: "init", reqId: "2", styleId: "wave", modelUrl: "/w.onnx", preferredEP: ["wasm"] });
    expect(await reply("2")).toMatchObject({ type: "error", code: "ep_unavailable" });
  });

  it("styles pixels and keeps the original transparency", async () => {
    send({ type: "infer", reqId: "1", styleId: "wave", width: 8, height: 4, pixels: pixels(8, 4) });
    const m = (await reply("1")) as Extract<FromWorker, { type: "result" }>;
    expect(m).toMatchObject({ type: "result", width: 8, height: 4 });
    expect([...new Uint8ClampedArray(m.pixels).slice(0, 4)]).toEqual([200, 200, 200, 100]);
  });

  it("refuses the wrong size for a fixed-size model", async () => {
    send({ type: "infer", reqId: "1", styleId: "pointilism", width: 8, height: 8, pixels: pixels(8, 8) });
    expect(await reply("1")).toMatchObject({ type: "error", message: expect.stringContaining("224x224") });
  });

  it("needs a style picture for AdaIN, and limits alpha to 0–1", async () => {
    send({ type: "infer", reqId: "1", styleId: "adain", width: 8, height: 8, pixels: pixels(8, 8) });
    expect(await reply("1")).toMatchObject({ type: "error", message: "No style image set for this request" });
    for (const k of ["a", "b", "c", "d", "e"]) send({ type: "style", reqId: `s${k}`, key: k, width: 8, height: 8, pixels: pixels(8, 8) });
    send({ type: "infer", reqId: "2", styleId: "adain", width: 8, height: 8, pixels: pixels(8, 8), styleKey: "e", alpha: 7 });
    expect(await reply("2")).toMatchObject({ type: "result" });
    expect(ort.feeds[0]!.alpha!.data[0]).toBe(1);
    send({ type: "infer", reqId: "3", styleId: "adain", width: 8, height: 8, pixels: pixels(8, 8), styleKey: "a" }); // only the last 4 are kept
    expect(await reply("3")).toMatchObject({ type: "error" });
  });

  it("replaces a waiting request with a newer one, and can cancel", async () => {
    const ask = (reqId: string) => send({ type: "infer", reqId, styleId: "wave", width: 4, height: 4, pixels: pixels(4, 4) });
    ask("1");
    ask("2");
    ask("3");
    expect(await reply("2")).toMatchObject({ type: "error", code: "cancelled" });
    expect(await reply("1")).toMatchObject({ type: "result" });
    expect(await reply("3")).toMatchObject({ type: "result" });
    ask("4");
    ask("5");
    send({ type: "cancel", reqId: "5" });
    send({ type: "cancel", reqId: "unknown" });
    expect(await reply("5")).toMatchObject({ type: "error", code: "cancelled" });
  });

  it("keeps two models in memory and frees the rest", async () => {
    for (const [i, styleId] of (["wave", "mosaic", "udnie"] as const).entries()) {
      send({ type: "init", reqId: `${i}`, styleId, modelUrl: "/x.onnx" });
      await reply(`${i}`);
    }
    await vi.waitFor(() => expect(ort.released).toHaveLength(1));
    send({ type: "dispose", styleId: "udnie" });
    send({ type: "dispose" });
    await vi.waitFor(() => expect(ort.released).toHaveLength(3));
  });
});
