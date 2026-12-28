import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { installBrowser } from "@/test/browser";
import { fakeSupabase, ROOM, USER } from "@/test/supabase";
import { checkFile, embeddedStore, encodeForStore, importImage, isEmbeddedImage, supabaseStore } from "./assets";

beforeAll(installBrowser);
const canvas = (w: number, h: number) => Object.assign(document.createElement("canvas"), { width: w, height: h });
const PNG = "data:image/png;base64,AAAA";

it("only accepts pictures as embedded sources", () => {
  expect(isEmbeddedImage(PNG)).toBe(true);
  for (const bad of ["https://evil.test/track.png", "data:image/svg+xml;base64,AAAA", "javascript:alert(1)", `${PNG}" onload="x`, 5]) expect(isEmbeddedImage(bad)).toBe(false);
});

it("checks type and size before reading a file", () => {
  expect(checkFile({ type: "image/gif", size: 1 })).toContain("PNG, JPG or WebP");
  expect(checkFile({ type: "image/png", size: 11 * 1024 * 1024 })).toContain("10 MB");
  expect(checkFile({ type: "image/png", size: 10 })).toBeNull();
});

describe("encodeForStore", () => {
  it("lowers quality first, then size, until it fits", async () => {
    const tries: Array<[number, number | undefined]> = [];
    const encode = async (c: HTMLCanvasElement, type: string, q?: number) => {
      tries.push([c.width, q]);
      return new Blob([new Uint8Array(c.width * (q ?? 1))], { type });
    };
    const out = await encodeForStore(canvas(1000, 500), { maxSide: 1000, maxBytes: 500 }, encode);
    expect(tries.slice(0, 3)).toEqual([[1000, 0.9], [1000, 0.75], [1000, 0.6]]);
    expect(out.width).toBeLessThan(1000);
    expect(out.blob.size).toBeLessThanOrEqual(500);
    expect(out.width / out.height).toBeCloseTo(2, 1);
  });
  it("uses JPEG where the browser can't write WebP", async () => {
    const encode = async (_c: HTMLCanvasElement, type: string) =>
      type === "image/webp" ? new Blob([new Uint8Array(900)], { type: "image/png" }) : new Blob(["x"], { type });
    expect((await encodeForStore(canvas(10, 10), { maxSide: 10, maxBytes: 100 }, encode)).blob.type).toBe("image/jpeg");
  });
  it("gives up with an explanation", async () => {
    const encode = async () => new Blob([new Uint8Array(999)], { type: "image/webp" });
    await expect(encodeForStore(canvas(10, 10), { maxSide: 10, maxBytes: 1 }, encode)).rejects.toThrow("too detailed");
  });
});

describe("embedded store", () => {
  it("round-trips a picture and refuses outside addresses", async () => {
    const store = embeddedStore();
    const { src } = await store.save(new Blob(["x"], { type: "image/png" }), 1, 1);
    await expect(store.resolve(src)).resolves.toBe(src);
    await expect(store.toDataUrl("https://evil.test/a.png")).rejects.toThrow();
  });
});

describe("supabase store", () => {
  let f: ReturnType<typeof fakeSupabase>;
  beforeEach(() => {
    f = fakeSupabase();
  });

  it("uploads into the room's folder and records the asset", async () => {
    const saved = await supabaseStore(f.supabase, ROOM, USER).save(new Blob(["x"], { type: "image/webp" }), 20, 10);
    expect(saved.src).toBe(`storage:${ROOM}/${saved.assetId}.webp`);
    expect(f.inserts[0]).toMatchObject({ table: "board_assets", row: { room_id: ROOM, uploaded_by: USER, width: 20, mime_type: "image/webp" } });
  });
  it("removes the file again when the record can't be written", async () => {
    f.insertResult.error = { message: "rls" };
    await expect(supabaseStore(f.supabase, ROOM, USER).save(new Blob(["x"], { type: "image/png" }), 1, 1)).rejects.toThrow("could not be saved");
    expect(f.storage.remove).toHaveBeenCalledOnce();
  });
  it("reports a refused upload", async () => {
    f.storage.upload.mockResolvedValueOnce({ error: { message: "denied" } });
    await expect(supabaseStore(f.supabase, ROOM, USER).save(new Blob(["x"], { type: "image/png" }), 1, 1)).rejects.toThrow("could not be uploaded");
  });
  it("signs each file once and never another room's", async () => {
    const store = supabaseStore(f.supabase, ROOM, USER);
    const src = `storage:${ROOM}/a.png`;
    expect(await store.resolve(src)).toBe(await store.resolve(src));
    expect(f.storage.createSignedUrl).toHaveBeenCalledOnce();
    await expect(store.resolve("storage:other-room/a.png")).rejects.toThrow();
    await expect(store.resolve(PNG)).resolves.toBe(PNG);
  });
  it("tries again after a failed signature", async () => {
    const store = supabaseStore(f.supabase, ROOM, USER);
    f.storage.createSignedUrl.mockResolvedValueOnce({ data: null, error: { message: "x" } });
    await expect(store.resolve(`storage:${ROOM}/a.png`)).rejects.toThrow("could not be loaded");
    await expect(store.resolve(`storage:${ROOM}/a.png`)).resolves.toContain("https://files.test/");
  });
  it("downloads for export", async () => {
    const store = supabaseStore(f.supabase, ROOM, USER);
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, blob: async () => new Blob(["x"], { type: "image/png" }) })));
    await expect(store.toDataUrl(`storage:${ROOM}/a.png`)).resolves.toMatch(/^data:image\/png;base64,/);
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false })));
    await expect(store.toDataUrl(`storage:${ROOM}/a.png`)).rejects.toThrow();
    await expect(store.toDataUrl(PNG)).resolves.toBe(PNG);
  });
});

describe("importImage", () => {
  it("shrinks and saves", async () => {
    vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width: 4000, height: 2000, close: () => undefined })));
    const out = await importImage(new File(["x"], "a.png", { type: "image/png" }), embeddedStore(), async (_c, type) => new Blob(["x"], { type }));
    expect(out).toMatchObject({ width: 1024, height: 512 });
  });
  it("explains unreadable and unsupported files", async () => {
    vi.stubGlobal("createImageBitmap", vi.fn(async () => Promise.reject(new Error("bad"))));
    const encode = async (_c: HTMLCanvasElement, type: string) => new Blob(["x"], { type });
    await expect(importImage(new File(["x"], "a.png", { type: "image/png" }), embeddedStore(), encode)).rejects.toThrow("can't read");
    await expect(importImage(new File(["x"], "a.pdf", { type: "application/pdf" }), embeddedStore(), encode)).rejects.toThrow("PNG, JPG or WebP");
  });
});
