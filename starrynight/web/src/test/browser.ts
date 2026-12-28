/** Stand-ins for browser features jsdom doesn't have (canvas, image loading, workers). Tests only. */
import { vi } from "vitest";
import type { FromWorker, ToWorker } from "@/contracts/worker";

/** A 2D context that accepts every call; reads return blank pixels and simple text widths. */
export function fakeContext(canvas: { width: number; height: number }) {
  const known: Record<string, unknown> = {
    canvas,
    measureText: (t: string) => ({ width: t.length * 8, actualBoundingBoxAscent: 10, actualBoundingBoxDescent: 3, fontBoundingBoxAscent: 10, fontBoundingBoxDescent: 3 }),
    getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
    createLinearGradient: () => ({ addColorStop: () => undefined }),
  };
  return new Proxy(known, {
    get: (t, k) => (k in t ? t[k as string] : (t[k as string] = vi.fn())),
    set: (t, k, v) => ((t[k as string] = v), true),
  });
}

const contexts = new WeakMap<object, unknown>();
export const contextOf = (c: HTMLCanvasElement) => c.getContext("2d") as unknown as Record<string, ReturnType<typeof vi.fn>>;

export function installBrowser() {
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement) {
    if (!contexts.has(this)) contexts.set(this, fakeContext(this));
    return contexts.get(this);
  } as unknown as HTMLCanvasElement["getContext"];
  HTMLCanvasElement.prototype.toDataURL = (type = "image/png") => `data:${type};base64,AAAA`;
  HTMLCanvasElement.prototype.toBlob = function (cb, type = "image/png") {
    cb(new Blob(["pixels"], { type }));
  };
  class FakeImage {
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    naturalWidth = 64;
    naturalHeight = 48;
    width = 64;
    height = 48;
    crossOrigin = "";
    decoding = "";
    private url = "";
    get src() {
      return this.url;
    }
    set src(v: string) {
      this.url = v;
      queueMicrotask(() => (v.includes("broken") ? this.onerror?.() : this.onload?.()));
    }
  }
  vi.stubGlobal("Image", FakeImage);
  vi.stubGlobal(
    "ImageData",
    class {
      constructor(
        readonly data: Uint8ClampedArray,
        readonly width: number,
        readonly height: number,
      ) {}
    },
  );
  vi.stubGlobal(
    "OffscreenCanvas",
    class {
      constructor(
        public width: number,
        public height: number,
      ) {}
      getContext() {
        return fakeContext(this);
      }
    },
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly cb: (entries: Array<{ contentRect: { width: number; height: number } }>) => void) {}
      observe() {
        this.cb([{ contentRect: { width: 1280, height: 800 } }]);
      }
      disconnect() {}
    },
  );
}

/** Answers like style-preview-worker: returns inverted pixels. */
export class FakeWorker {
  static failWith: { code: "ep_unavailable" | "model_missing"; message: string } | null = null;
  static created: FakeWorker[] = [];
  readonly sent: ToWorker[] = [];
  private readonly listeners: Array<(e: MessageEvent<FromWorker>) => void> = [];
  constructor() {
    FakeWorker.created.push(this);
  }
  addEventListener(_t: string, l: (e: MessageEvent<FromWorker>) => void) {
    this.listeners.push(l);
  }
  terminate() {}
  postMessage(msg: ToWorker) {
    this.sent.push(msg);
    const reply = (m: FromWorker) => queueMicrotask(() => this.listeners.forEach((l) => l({ data: m } as MessageEvent<FromWorker>)));
    if (msg.type === "init") {
      if (FakeWorker.failWith) reply({ type: "error", reqId: msg.reqId, ...FakeWorker.failWith });
      else reply({ type: "ready", reqId: msg.reqId, styleId: msg.styleId, ep: "wasm", loadMs: 1 });
    } else if (msg.type === "style") reply({ type: "styleReady", reqId: msg.reqId, key: msg.key });
    else if (msg.type === "infer")
      reply({
        type: "result",
        reqId: msg.reqId,
        styleId: msg.styleId,
        width: msg.width,
        height: msg.height,
        pixels: new Uint8ClampedArray(msg.pixels).map((v) => 255 - v).buffer,
        timings: { preMs: 1, inferMs: 12, postMs: 1, totalMs: 14 },
        ep: "wasm",
      });
  }
}
