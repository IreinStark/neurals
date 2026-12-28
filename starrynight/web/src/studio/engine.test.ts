import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeWorker, installBrowser } from "@/test/browser";
import type { SessionEntry, Work } from "./engine";

type Handler = (init: RequestInit, url: string) => { status?: number; body?: unknown } | Promise<{ status?: number; body?: unknown }>;
let routes: Record<string, Handler>;
let calls: Array<{ key: string; init: RequestInit }>;
let NS: (typeof import("./engine"))["default"];

const SESSION = { email: "irein.ogunsan@neu.edu.tr", access: "acc", refresh: "ref" };
async function start(session: typeof SESSION | null = null) {
  if (session) localStorage.setItem("ns.session", JSON.stringify(session));
  vi.resetModules();
  NS = (await import("./engine")).default;
}
const server = (over: object = {}) => ({
  id: 7, title: "Bridge", kind: "image", style: "wave", media_url: "/m/7.jpg", poster_url: null, duration: "", likes: 2, views: 5,
  liked: false, created_at: "2026-10-27T08:00:00Z", client_id: "w1", share_token: null, owner: { name: "Irein" }, ...over,
});
const work = (over: Partial<Work> = {}): Work => ({ id: "w1", t: "Bridge", s: "wave", type: "image", likes: 0, views: 0, fav: false, src: "data:image/jpeg;base64,AAAA", ...over });
const STATS = { works: 1, views: 5, favorites: 0, used_bytes: 1, quota_bytes: 9 };
const called = (key: string) => calls.filter((c) => c.key === key);

beforeAll(installBrowser);
beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("Worker", FakeWorker);
  FakeWorker.failWith = null;
  FakeWorker.created.length = 0;
  localStorage.clear();
  sessionStorage.clear();
  routes = {};
  calls = [];
  vi.stubGlobal("fetch", async (input: string, init: RequestInit = {}) => {
    if (input.startsWith("data:")) return { blob: async () => new Blob(["x"], { type: "image/jpeg" }) }; // jsdom's Blob doesn't fit Node's Response
    const key = `${init.method ?? "GET"} ${input}`;
    calls.push({ key, init });
    const h = routes[key];
    if (!h) throw new TypeError("network down");
    const { status = 200, body } = await h(init, input);
    return new Response(status === 204 ? null : typeof body === "string" ? body : JSON.stringify(body ?? null), { status });
  });
});
afterEach(() => vi.useRealTimers());

describe("styling pictures", () => {
  it("runs the model once per picture and style", async () => {
    await start();
    const a = await NS.stylizeImage("data:pic", "wave");
    expect(a).toMatchObject({ ms: 14, ep: "wasm", width: 64, height: 48 });
    await NS.stylizeImage("data:pic", "wave");
    expect(FakeWorker.created[0]!.sent.filter((m) => m.type === "infer")).toHaveLength(1);
    await expect(NS.stylizeImage("data:pic", "nope")).rejects.toThrow("Unknown style");
    await expect(NS.stylizeImage("data:broken", "wave")).rejects.toThrow("can't read that image");
    expect(NS.styleFor("cyber")).toBe("tokyo-ghoul");
  });

  it("applies a custom style in the browser, or on the server when the browser can't", async () => {
    await start();
    expect(await NS.stylizeCustom("data:a", "data:b", 0.5)).toMatchObject({ where: "browser" });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.resetModules();
    FakeWorker.failWith = { code: "ep_unavailable", message: "no wasm" };
    await start();
    routes["POST /api/v2/adain/image/"] = () => ({ body: { image: "data:done", width: 1, height: 1, ms: 5, alpha: 1 } });
    expect(await NS.stylizeCustom("data:a", "data:b")).toMatchObject({ where: "server", dataUrl: "data:done" });
    routes["POST /api/v2/adain/image/"] = () => ({ status: 413, body: { error: { code: "too_large", message: "Too large" } } });
    await expect(NS.stylizeCustom("data:c", "data:b")).rejects.toThrow("Too large");
    delete routes["POST /api/v2/adain/image/"];
    await expect(NS.stylizeCustom("data:d", "data:b")).rejects.toThrow("no wasm"); // the browser's reason, not "server down"
    warn.mockRestore();
  });

  it("styles live video frame by frame", async () => {
    await start();
    const video = Object.assign(document.createElement("video"), {});
    Object.defineProperties(video, { readyState: { value: 4 }, videoWidth: { value: 320 }, videoHeight: { value: 240 } });
    const canvas = document.createElement("canvas");
    const live = NS.live(video, canvas);
    const seen: number[] = [];
    live.onStats((s) => seen.push(s.fps));
    live.start();
    live.start();
    expect(live.ready).toBe(false);
    live.setStyle("wave");
    await vi.waitFor(() => expect(seen.length).toBeGreaterThan(2));
    expect(live.ready).toBe(true);
    expect(live.stats.ep).toBe("wasm");
    expect(canvas.width).toBe(256);
    live.stop();
  });
});

describe("accounts", () => {
  it("signs in, knows the person's name and signs out on the server too", async () => {
    await start();
    expect([NS.auth.user(), NS.auth.initials(), NS.auth.displayName()]).toEqual([null, null, null]);
    routes["POST /accounts/login/"] = () => ({ body: { access: "a", refresh: "r" } });
    await NS.api.login(" Irein.Ogunsan@neu.edu.tr ", "pw");
    expect([NS.auth.initials(), NS.auth.displayName()]).toEqual(["IO", "Irein Ogunsan"]);
    expect(JSON.parse(localStorage.getItem("ns.session")!)).toMatchObject({ email: "irein.ogunsan@neu.edu.tr" });
    NS.auth.logout();
    expect(called("POST /accounts/logout/")).toHaveLength(1);
    expect(localStorage.getItem("ns.session")).toBeNull();
  });

  it("registers and then signs in; Google; reset", async () => {
    await start();
    routes["POST /accounts/register/"] = () => ({ status: 201, body: {} });
    routes["POST /accounts/login/"] = () => ({ body: { access: "a", refresh: "r" } });
    await NS.api.register("New@neu.edu.tr", "pw");
    expect(JSON.parse(String(called("POST /accounts/register/")[0]!.init.body))).toMatchObject({ username: "new@neu.edu.tr" });
    routes["GET /accounts/google/"] = () => ({ body: { client_id: "cid" } });
    expect(await NS.api.googleConfig()).toEqual({ client_id: "cid" });
    routes["POST /accounts/google/"] = () => ({ body: { access: "g", refresh: "r", email: "G@x.test" } });
    expect(await NS.api.google("cred")).toMatchObject({ email: "g@x.test" });
    routes["POST /accounts/google/link/"] = () => ({ body: {} });
    await NS.api.linkGoogle("cred");
    routes["POST /accounts/forgot-password/"] = () => ({ body: { message: "sent" } });
    expect(await NS.api.forgot("a@b.c")).toEqual({ message: "sent" });
    routes["POST /accounts/reset-password/"] = () => ({ body: { message: "ok" } });
    expect(await NS.api.reset("u", "t", "p")).toEqual({ message: "ok" });
  });

  it("turns server answers into sentences", async () => {
    await start();
    const failing = async (status: number, body: unknown) => {
      routes["POST /accounts/login/"] = () => ({ status, body });
      return NS.api.login("a@b.c", "x").catch((e: Error) => e.message);
    };
    expect(await failing(401, { detail: "No active account" })).toBe("Wrong email or password.");
    expect(await failing(400, { password: ["Too short."], email: "Taken." })).toBe("Too short. Taken.");
    expect(await failing(400, { error: "Plain" })).toBe("Plain");
    expect(await failing(400, { error: { message: "Nested" } })).toBe("Nested");
    expect(await failing(418, null)).toBe("Request failed (418)");
    expect(await failing(500, "<html>")).toContain("backend isn't running");
    expect(await failing(404, "<html>")).toContain("sign-in server isn't available");
    delete routes["POST /accounts/login/"];
    expect(await NS.api.login("a@b.c", "x").catch((e: Error) => e.message)).toContain("backend isn't running");
  });

  it("renews an expired access token once and retries; signs out when that is refused", async () => {
    await start(SESSION);
    let renewed = 0;
    routes["POST /accounts/login/refresh/"] = () => (renewed++, { body: { access: "new" } });
    routes["GET /style_transfer/video-status/j/"] = (init) =>
      new Headers(init.headers).get("Authorization") === "Bearer new" ? { body: { status: "queued", progress: 0 } } : { status: 401, body: {} };
    await Promise.all([NS.api.jobStatus("j"), NS.api.jobStatus("j")]);
    expect(renewed).toBe(1);
    expect(NS.auth.user()).toMatchObject({ access: "new", refresh: "ref" });

    routes["POST /accounts/login/refresh/"] = () => ({ status: 401, body: {} });
    routes["GET /style_transfer/video-status/j/"] = () => ({ status: 401, body: { detail: "expired" } });
    await expect(NS.api.jobStatus("j")).rejects.toThrow("expired");
    expect(NS.auth.user()).toBeNull();
  });
});

describe("video jobs", () => {
  it("submits and waits for the result", async () => {
    await start();
    vi.useFakeTimers();
    routes["POST /style_transfer/webcam-video/"] = (init) => ({ body: { job_id: "j", style: (init.body as FormData).get("style") } });
    expect(await NS.api.submitVideo(new Blob(["v"]), "cyber")).toMatchObject({ style: "tokyo-ghoul" });
    await expect(NS.api.submitVideo(new Blob(["v"]), "nope")).rejects.toThrow("Unknown style");
    routes["POST /style_transfer/webcam-video/"] = () => ({ status: 404, body: "<html>" });
    await expect(NS.api.submitVideo(new Blob(["v"]), "wave")).rejects.toThrow("Video styling isn't available on this site");
    routes["POST /api/v2/adain/video/"] = () => ({ status: 404, body: "<html>" });
    await expect(NS.api.submitAdainVideo(new Blob(["v"]), new Blob(["s"]), 1)).rejects.toThrow("Video styling isn't available");
    routes["POST /api/v2/adain/video/"] = (init) => ({ body: { job_id: "j", alpha: (init.body as FormData).get("alpha") } });
    expect(await NS.api.submitAdainVideo(new Blob(["v"]), new Blob(["s"]), 9)).toMatchObject({ alpha: "1" });

    const answers = [{ status: "processing", progress: 140 }, { status: "completed", progress: 100, video_url: "/v.mp4" }];
    routes["GET /style_transfer/video-status/j/"] = () => ({ body: answers.shift() });
    const progress: number[] = [];
    const done = NS.api.waitForJob("j", (p) => progress.push(p), () => false);
    await vi.advanceTimersByTimeAsync(1500);
    expect(await done).toBe("/v.mp4");
    expect(progress).toEqual([100, 100]);
    routes["GET /style_transfer/video-status/j/"] = () => ({ body: { status: "failed", progress: 1, error: "Bad file" } });
    await expect(NS.api.waitForJob("j", () => undefined, () => false)).rejects.toThrow("Bad file");
    await expect(NS.api.waitForJob("j", () => undefined, () => true)).rejects.toThrow("cancelled");
  });
});

describe("gallery", () => {
  it("keeps works in this browser when signed out, and uploads them after sign-in", async () => {
    await start();
    await NS.gallery.save(work());
    expect((await NS.gallery.load()).map((w) => w.id)).toEqual(["w1"]);
    await expect(NS.gallery.share(work())).rejects.toThrow("Sign in to share");

    await start(SESSION);
    routes["POST /api/v2/gallery/"] = () => ({ status: 201, body: server() });
    routes["GET /api/v2/gallery/"] = () => ({ body: { works: [server()], stats: STATS } });
    const works = await NS.gallery.load();
    expect(works[0]).toMatchObject({ id: "w1", sid: 7, src: "/m/7.jpg" });
    expect(NS.gallery.stats).toEqual(STATS);
    expect(NS.gallery.owner).toBe(SESSION.email);
    await NS.gallery.load();
    expect(called("POST /api/v2/gallery/")).toHaveLength(1); // moved, not copied again
  });

  it("saves, likes, shares, unshares and deletes on the server", async () => {
    await start(SESSION);
    routes["POST /api/v2/gallery/"] = () => ({ status: 201, body: server() });
    routes["GET /api/v2/gallery/?sort=newest"] = () => ({ body: { stats: STATS } });
    routes["POST /api/v2/gallery/7/like/"] = () => ({ body: { liked: true, likes: 3 } });
    const w = await NS.gallery.save(work({ fav: true }));
    expect(w).toMatchObject({ sid: 7, liked: true, likes: 3 });
    routes["POST /api/v2/gallery/7/share/"] = () => ({ body: { token: "tok" } });
    expect(await NS.gallery.share(w)).toBe(`${location.origin}/s/tok/`);
    expect(await NS.gallery.share(work())).toContain("/s/tok/"); // finds the server copy by id
    routes["DELETE /api/v2/gallery/7/share/"] = () => ({ status: 204 });
    await NS.gallery.unshare(w);
    expect(w.token).toBeNull();
    routes["DELETE /api/v2/gallery/7/"] = () => ({ status: 204 });
    await NS.gallery.remove("w1");
    expect(called("DELETE /api/v2/gallery/7/")).toHaveLength(1);
  });

  it("keeps a work when the server is down, and says so", async () => {
    await start(SESSION);
    const errors: string[] = [];
    const listen = (e: Event) => errors.push((e as CustomEvent<string>).detail);
    window.addEventListener("ns:gallery-error", listen);
    await NS.gallery.save(work({ type: "video", vid: new Blob(["v"], { type: "video/webm" }), dur: "0:03" }));
    expect(errors[0]).toContain("backend isn't running");
    expect((await NS.gallery.load()).map((w) => w.id)).toEqual(["w1"]);
    await NS.gallery.save(work({ id: "w2", src: undefined }));
    expect(errors.at(-1)).toContain("Nothing to upload");
    window.removeEventListener("ns:gallery-error", listen);
  });

  it("never shows one person's offline works to another", async () => {
    await start(SESSION);
    await NS.gallery.save(work());
    await start({ ...SESSION, email: "someone@else.test" });
    expect(await NS.gallery.load()).toEqual([]);
  });

  it("opens shared works, or null when removed", async () => {
    await start();
    routes["GET /api/v2/share/tok/"] = () => ({ body: server({ kind: "video", poster_url: "/p.jpg", media_url: "/v.mp4" }) });
    expect(await NS.gallery.shared("tok")).toMatchObject({ id: "tok", by: "Irein", src: "/p.jpg", video: "/v.mp4" });
    expect(await NS.gallery.shared("gone")).toBeNull();
  });
});

describe("sessions", () => {
  const entry = (id: string, at: number): SessionEntry => ({ id, label: id, thumb: "", at, content: "c", style: "wave", intensity: 1 });
  it("keeps the last 20, and hands guest history over at sign-in", async () => {
    await start();
    const now = Date.now();
    for (let i = 0; i < 22; i++) await NS.sessions.add(entry(`e${i}`, now + i));
    expect(await NS.sessions.list()).toHaveLength(20);
    await NS.sessions.remove("e21");
    expect((await NS.sessions.list())[0]!.id).toBe("e20");
    await NS.sessions.claim(); // signed out: nothing to do
    routes["POST /accounts/login/"] = () => ({ body: { access: "a", refresh: "r" } });
    await NS.api.login("a@b.c", "x");
    expect(await NS.sessions.list()).toEqual([]);
    await NS.sessions.claim();
    expect(await NS.sessions.list()).toHaveLength(19);
  });
  it("remembers how a work was made", async () => {
    await start();
    await NS.sessions.keepRecipe("w1", { content: "c", style: "wave", intensity: 0.5 });
    expect(await NS.sessions.recipe("w1")).toMatchObject({ intensity: 0.5 });
    expect(await NS.sessions.recipe("none")).toBeNull();
  });
  it("carries on without storage", async () => {
    vi.stubGlobal("indexedDB", { open: () => { throw new Error("blocked"); } });
    await start();
    await NS.sessions.add(entry("a", 1));
    await NS.sessions.remove("a");
    await NS.sessions.keepRecipe("a", { content: "", style: "", intensity: 1 });
    expect([await NS.sessions.list(), await NS.sessions.recipe("a"), await NS.gallery.load()]).toEqual([[], null, []]);
    await NS.gallery.save(work());
    await NS.gallery.remove("w1");
  });
});

describe("live stream", () => {
  class Socket {
    static OPEN = 1;
    static last: Socket;
    readyState = 1;
    sent: Array<Record<string, unknown>> = [];
    onmessage: ((e: { data: string }) => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(readonly url: string) {
      Socket.last = this;
    }
    send(m: string) {
      this.sent.push(JSON.parse(m) as Record<string, unknown>);
    }
    close() {
      this.onclose?.();
    }
    say(m: object) {
      this.onmessage?.({ data: JSON.stringify(m) });
    }
  }
  const track = { getSettings: () => ({ width: 1280 }), stop: vi.fn() };
  const camera = { getVideoTracks: () => [track] } as unknown as MediaStream;
  let pc: { connectionState: string; onconnectionstatechange: () => void; ontrack: (e: object) => void; params: { encodings: object[] } };
  let unmute: () => void;

  beforeEach(() => {
    vi.stubGlobal("WebSocket", Socket);
    vi.stubGlobal("MediaStream", class {
      tracks: Array<{ stop: () => void }> = [];
      addTrack(t: { stop: () => void }) {
        this.tracks.push(t);
      }
      getTracks() {
        return this.tracks;
      }
    });
    vi.stubGlobal("RTCPeerConnection", class {
      iceGatheringState = "complete";
      connectionState = "new";
      localDescription = { sdp: "offer-sdp" };
      onconnectionstatechange = () => undefined;
      ontrack = () => undefined;
      params = { encodings: [{}] };
      constructor() {
        pc = this as unknown as typeof pc;
      }
      addTrack() {
        return { getParameters: () => this.params, setParameters: async () => undefined };
      }
      createOffer = async () => ({});
      setLocalDescription = async () => undefined;
      setRemoteDescription = async () => undefined;
      getStats = async () =>
        new Map<string, object>([
          ["a", { type: "candidate-pair", nominated: true, currentRoundTripTime: 0.02 }],
          ["b", { type: "outbound-rtp", kind: "video", framesEncoded: 10, totalEncodeTime: 0.05 }],
          ["c", { type: "inbound-rtp", kind: "video", framesPerSecond: 12, jitterBufferEmittedCount: 10, jitterBufferDelay: 0.1, framesDecoded: 10, totalDecodeTime: 0.02 }],
        ]);
      close() {}
    });
  });

  async function connect() {
    await start(SESSION);
    const p = NS.rtc.connect(camera, { key: "wave", alpha: 1 });
    p.catch(() => undefined);
    Socket.last.say({ type: "hello", iceServers: [] });
    await vi.waitFor(() => expect(Socket.last.sent[0]).toMatchObject({ type: "offer", sdp: "offer-sdp", style: "wave", temporal: true }));
    return p;
  }

  it("connects, measures delay, changes settings and closes", async () => {
    const pending = connect();
    await vi.waitFor(() => expect(Socket.last?.sent.length).toBe(1));
    expect(Socket.last.url).toContain("token=acc");
    Socket.last.say({ type: "answer", sdp: "x" });
    const live = await pending;
    expect(live.ready).toBe(false);
    const states: string[] = [];
    live.onState((s) => states.push(s));
    pc.ontrack({ track: { addEventListener: (_: string, f: () => void) => (unmute = f), stop: vi.fn() } });
    unmute();
    expect([live.ready, live.state, states]).toEqual([true, "live", ["live"]]);
    Socket.last.say({ type: "stats", fps: 11, pipelineMs: 70, side: 160 });
    const stats = await new Promise<{ latencyMs: number; glassToGlassMs: number; recvFps: number }>((r) => live.onStats(r));
    expect(stats).toMatchObject({ latencyMs: 90, glassToGlassMs: 107, recvFps: 12 });
    expect(live.stats.fps).toBe(11);
    live.setStyle("raw");
    live.setAlpha(3);
    live.setTemporal(false);
    live.setStyleImage("data:x");
    expect(Socket.last.sent.slice(1)).toEqual([{ type: "style", style: "raw" }, { type: "config", alpha: 1 }, { type: "config", temporal: false }, { type: "style_image", image: "data:x" }]);
    const warned = vi.fn();
    window.addEventListener("ns:live-error", warned, { once: true });
    Socket.last.say({ type: "error", code: "bad_style", message: "No" });
    expect(warned).toHaveBeenCalledOnce();
    live.close();
    expect(live.state).toBe("closed");
  });

  it("reports a dropped connection", async () => {
    const pending = connect();
    await vi.waitFor(() => expect(Socket.last?.sent.length).toBe(1));
    Socket.last.say({ type: "answer", sdp: "x" });
    const live = await pending;
    const seen = vi.fn();
    live.onState(seen);
    pc.connectionState = "failed";
    pc.onconnectionstatechange();
    expect(seen).toHaveBeenCalledWith("failed", "The live connection dropped.");
  });

  it("explains why it can't start", async () => {
    await start();
    await expect(NS.rtc.connect({ getVideoTracks: () => [] } as unknown as MediaStream, { key: "wave", alpha: 1 })).rejects.toThrow("Start the camera first");
    const busy = NS.rtc.connect(camera, { key: "wave", alpha: 1 });
    Socket.last.say({ type: "error", code: "busy", message: "Server is busy" });
    await expect(busy).rejects.toThrow("Server is busy");
    const down = NS.rtc.connect(camera, { key: "wave", alpha: 1 });
    Socket.last.onerror!();
    await expect(down).rejects.toThrow("Can't reach the live server");
    vi.stubGlobal("RTCPeerConnection", undefined);
    await expect(NS.rtc.connect(camera, { key: "wave", alpha: 1 })).rejects.toThrow("isn't supported");
  });
});
