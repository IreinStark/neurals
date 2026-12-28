import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { listNodes } from "@/collab/schema";
import type { BoardNode } from "@/contracts/board";
import { contextOf, FakeWorker, installBrowser } from "@/test/browser";
import { StyleClient, type WorkerLike } from "@/ml/styleClient";
import { embeddedStore } from "./assets";
import { buildTimeline, downloadFile, exportBoard, fileName, pickVideoType } from "./exporting";
import { boundsOfNodes, inlineImages, outputSize } from "./raster";
import { commitRegion, mixStrength, REGION_STYLES, styleRegion } from "./regionStyle";

beforeAll(installBrowser);
afterEach(() => vi.useRealTimers());

const rect = (id: string, x: number, createdAt = 0): BoardNode => ({
  id, type: "rect", x, y: 0, width: 100, height: 50, fill: "#fff", stroke: "#000", strokeWidth: 1,
  rotation: 0, scaleX: 1, scaleY: 1, createdBy: "u", createdAt, updatedAt: 0,
});

describe("areas", () => {
  it("covers all nodes with padding", () => {
    expect(boundsOfNodes([])).toBeNull();
    expect(boundsOfNodes([rect("a", 0), rect("b", 200)], 10)).toEqual({ x: -10, y: -10, width: 320, height: 70 });
  });
  it("caps the output and can force even sizes for video", () => {
    expect(outputSize({ x: 0, y: 0, width: 1000, height: 500 }, 2, 1000)).toEqual({ width: 1000, height: 500 });
    const even = outputSize({ x: 0, y: 0, width: 333, height: 111 }, 1, 9999, true);
    expect([even.width % 2, even.height % 2]).toEqual([0, 0]);
  });
  it("leaves out pictures it can't load", async () => {
    const image = (src: string) => ({ ...rect(src, 0), type: "image", src, assetId: "x" }) as unknown as BoardNode;
    const got = await inlineImages([image("data:image/png;base64,AAAA"), image("https://gone.test/x.png"), rect("r", 0)], embeddedStore());
    expect([...got.keys()]).toEqual(["data:image/png;base64,AAAA"]);
  });
});

describe("video", () => {
  it("prefers H.264 MP4, then any MP4, then WebM", () => {
    expect(pickVideoType(() => true)).toEqual({ type: "video/mp4;codecs=avc1.42E028", ext: "mp4" });
    expect(pickVideoType((t) => t.includes("webm"))?.ext).toBe("webm");
    expect(pickVideoType(() => false)).toBeNull();
  });
  it("replays objects in the order they were made, in a bounded number of steps", () => {
    expect(buildTimeline([rect("b", 0, 2), rect("a", 0, 1)]).map((s) => s.nodes[0]!.id)).toEqual(["a", "b"]);
    const many = buildTimeline(Array.from({ length: 500 }, (_, i) => rect(`n${i}`, 0, i)));
    expect(many.length).toBeLessThanOrEqual(60);
    expect(many.flatMap((s) => s.nodes)).toHaveLength(500);
    expect(many.at(-1)!.endMs).toBeLessThanOrEqual(8000);
  });
});

describe("exportBoard", () => {
  const assets = embeddedStore();
  it("refuses an empty board", () => expect(exportBoard("png", [], "room", assets)).rejects.toThrow("empty"));
  it("saves SVG and PNG", async () => {
    const svg = await exportBoard("svg", [rect("a", 0)], "abcdefghij", assets);
    expect(svg.name).toBe("starrynight-board-abcdefgh.svg");
    expect(svg.blob.type).toBe("image/svg+xml");
    expect((await exportBoard("png", [rect("a", 0)], "r", assets)).blob.type).toBe("image/png");
  });
  it("records a video with the type the browser supports", async () => {
    HTMLCanvasElement.prototype.captureStream = () => ({}) as MediaStream;
    class Recorder {
      static isTypeSupported = (t: string) => t === "video/webm";
      ondataavailable: ((e: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      onerror = null;
      start() {}
      stop() {
        this.ondataavailable?.({ data: new Blob(["v"]) });
        this.onstop?.();
      }
    }
    vi.stubGlobal("MediaRecorder", Recorder);
    const progress: number[] = [];
    const file = await exportBoard("mp4", [rect("a", 0)], "r", assets, (f) => progress.push(f));
    expect(file.name).toBe(fileName("r", "webm"));
    expect(progress.at(-1)).toBe(1);
    vi.stubGlobal("MediaRecorder", undefined);
    await expect(exportBoard("mp4", [rect("a", 0)], "r", assets)).rejects.toThrow("can't record video");
  });
  it("starts a download", () => {
    URL.createObjectURL = () => "blob:x";
    URL.revokeObjectURL = () => undefined;
    const clicked = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    downloadFile({ blob: new Blob([]), name: "a.png" });
    expect(clicked).toHaveBeenCalledOnce();
  });
});

describe("styling an area", () => {
  const region = { x: 0, y: 0, width: 200, height: 100 };
  it("offers only the one-click styles", () => expect(REGION_STYLES.map((s) => s.id)).not.toContain("adain"));
  it("styles what is inside, at the smaller size used without a GPU", async () => {
    const client = new StyleClient(new FakeWorker() as unknown as WorkerLike);
    const out = await styleRegion([rect("a", 0)], region, "wave", client, embeddedStore());
    expect(out.before.width).toBe(400);
    expect(Math.max(out.result.width, out.result.height)).toBeLessThanOrEqual(384);
    await expect(styleRegion([rect("far", 5000)], region, "wave", client, embeddedStore())).rejects.toThrow("nothing in this area");
  });
  it("mixes by strength", () => {
    const [a, b, out] = [0, 0, 0].map(() => document.createElement("canvas"));
    mixStrength(a!, b!, 5, out!);
    expect(contextOf(out!).drawImage).toHaveBeenCalledTimes(2);
  });
  it("commits one image node that remembers its style and sources", () => {
    const doc = new Y.Doc();
    commitRegion(doc, region, "wave", { src: "s", assetId: "i" }, [rect("a", 0), rect("far", 5000)], "me");
    expect(listNodes(doc)[0]).toMatchObject({ type: "image", styleId: "wave", sourceNodeIds: ["a"], width: 200, createdBy: "me" });
  });
});
