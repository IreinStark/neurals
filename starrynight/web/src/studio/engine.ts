/**
 * Neural Style Studio engine — the real functionality behind the designer's UI.
 *
 * The design file (web/studio/index.html) keeps its own markup and styling; wherever it
 * used to fake something (CSS colour filters, timed progress bars, fake sign-in), it now
 * calls `window.NS`, defined here:
 *   - NS.stylizeImage / NS.live   → in-browser TransformerNet ONNX via style-preview-worker
 *   - NS.api                      → Django (auth, video jobs) through the same-origin proxy
 *   - NS.auth / NS.gallery        → session + persistent gallery (IndexedDB)
 */
import type { StyleId } from "@/contracts/styles";
import type { ExecutionProvider } from "@/contracts/worker";
import { paintVideo } from "./browserVideo";
import { StyleClient, StyleError, type StyleResult } from "@/ml/styleClient";

declare const __GOOGLE_CLIENT_ID__: string | undefined; // set by scripts/build-studio.mjs

/** Design style keys → trained model ids. */
export const DESIGN_STYLES: Record<string, StyleId> = {
  starry: "starry-night",
  wave: "wave",
  cyber: "tokyo-ghoul",
  garden: "lazy",
};

const scriptUrl = (document.currentScript as HTMLScriptElement | null)?.src ?? `${location.origin}/studio/engine.js`;
const workerUrl = new URL("./style-preview-worker.js", scriptUrl);

let client: StyleClient | null = null;
function getClient(): StyleClient {
  if (!client) client = new StyleClient(new Worker(workerUrl, { type: "module", name: "style-preview-worker" }));
  return client;
}

function styleFor(key: string): StyleId | null {
  return DESIGN_STYLES[key] ?? null;
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = "async";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("This browser can't read that image. Use a JPG, PNG or WebP file."));
    img.src = src;
  });
}

function toCanvas(result: StyleResult): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = result.width;
  c.height = result.height;
  c.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(result.pixels), result.width, result.height), 0, 0);
  return c;
}

// --------------------------------------------------------------- images ---
export interface ImageStyleResult {
  dataUrl: string;
  ms: number;
  ep: ExecutionProvider;
  width: number;
  height: number;
}

const imageCache = new Map<string, Promise<ImageStyleResult>>();

/** Stylize an image (data URL or URL) with a design style key. Cached per (src, style, size). */
function stylizeImage(src: string, key: string, maxSide = 512): Promise<ImageStyleResult> {
  const styleId = styleFor(key);
  if (!styleId) return Promise.reject(new StyleError("internal", `Unknown style ${key}`));
  const cacheKey = `${styleId}|${maxSide}|${src.length}|${src.slice(-64)}`;
  let p = imageCache.get(cacheKey);
  if (!p) {
    p = (async () => {
      const img = await loadImage(src);
      const res = await getClient().stylizeSource(styleId, img, img.naturalWidth, img.naturalHeight, maxSide);
      const canvas = toCanvas(res);
      return {
        dataUrl: canvas.toDataURL("image/jpeg", 0.92),
        ms: Math.round(res.timings.totalMs),
        ep: res.ep,
        width: res.width,
        height: res.height,
      };
    })();
    p.catch(() => imageCache.delete(cacheKey));
    imageCache.set(cacheKey, p);
    while (imageCache.size > 24) imageCache.delete(imageCache.keys().next().value as string);
  }
  return p;
}

/** Cheap content hash for cache keys (FNV-1a over the string). */
function hashString(str: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36) + str.length.toString(36);
}

async function dataUrlToBlob(src: string): Promise<Blob> {
  return (await fetch(src)).blob();
}

export interface CustomStyleResult extends ImageStyleResult {
  /** "browser" = AdaIN ONNX in the worker; "server" = Django /api/v2/adain/image/. */
  where: "browser" | "server";
}

const customCache = new Map<string, Promise<CustomStyleResult>>();

/**
 * Arbitrary style transfer (AdaIN): apply ANY style image to the content.
 * Runs in the browser; if the model can't run there, falls back to the Django endpoint.
 */
function stylizeCustom(contentSrc: string, styleSrc: string, alpha = 1, maxSide = 512): Promise<CustomStyleResult> {
  const a = Math.round(Math.max(0, Math.min(1, alpha)) * 100) / 100;
  const styleKey = `style-${hashString(styleSrc)}`;
  const cacheKey = `${hashString(contentSrc)}|${styleKey}|${a}|${maxSide}`;
  let p = customCache.get(cacheKey);
  if (!p) {
    p = (async (): Promise<CustomStyleResult> => {
      try {
        const [img, styleImg] = await Promise.all([loadImage(contentSrc), loadImage(styleSrc)]);
        const c = getClient();
        // Always re-send: the worker only keeps the last few style images, so "sent once" isn't enough.
        await c.setStyleImage(styleKey, styleImg, styleImg.naturalWidth, styleImg.naturalHeight);
        const res = await c.stylizeSource("adain", img, img.naturalWidth, img.naturalHeight, maxSide, undefined, {
          styleKey,
          alpha: a,
        });
        const canvas = toCanvas(res);
        return {
          dataUrl: canvas.toDataURL("image/jpeg", 0.92),
          ms: Math.round(res.timings.totalMs),
          ep: res.ep,
          width: res.width,
          height: res.height,
          where: "browser",
        };
      } catch (browserErr) {
        console.warn("In-browser AdaIN failed, trying the server:", browserErr);
        try {
          const r = await api.adainImage(await dataUrlToBlob(contentSrc), await dataUrlToBlob(styleSrc), a, maxSide);
          return { dataUrl: r.image, ms: Math.round(r.ms), ep: "wasm", width: r.width, height: r.height, where: "server" };
        } catch (serverErr) {
          throw serverErr instanceof ApiFailure && serverErr.status !== 0 ? serverErr : browserErr;
        }
      }
    })();
    p.catch(() => customCache.delete(cacheKey));
    customCache.set(cacheKey, p);
    while (customCache.size > 24) customCache.delete(customCache.keys().next().value as string);
  }
  return p;
}

/** Paint a clip on this device. `custom` is a style picture; otherwise `key` is a preset. */
async function stylizeVideo(
  file: Blob,
  key: string,
  custom: string | null,
  opts: VideoOptions,
  onProgress: (percent: number) => void,
  isCancelled: () => boolean,
): Promise<Blob> {
  const c = getClient();
  const styleId = custom ? "adain" : styleFor(key);
  if (!styleId) throw new StyleError("internal", `Unknown style ${key}`);
  const ep = await c.init(styleId);
  // a graphics card paints full frames quickly; without one, smaller frames keep the wait bearable
  const maxSide = ep === "wasm" ? 320 : 512;
  let extra: { styleKey?: string; alpha?: number } = {};
  if (custom) {
    const img = await loadImage(custom);
    const styleKey = `style-${hashString(custom)}`;
    await c.setStyleImage(styleKey, img, img.naturalWidth, img.naturalHeight);
    extra = { styleKey, alpha: opts.intensity ?? 1 };
  }
  return paintVideo(file, {
    start: opts.start,
    end: opts.end,
    duration: opts.duration,
    intensity: custom ? 1 : opts.intensity,
    paint: (video, scratch) => c.stylizeSource(styleId, video, video.videoWidth, video.videoHeight, maxSide, scratch, extra),
    onProgress,
    isCancelled,
  });
}

/** Warm a style's model so the first click feels instant. */
function preload(key: string): void {
  const id = styleFor(key);
  if (id) getClient().init(id).catch(() => undefined);
}

// ----------------------------------------------------------------- live ---
export interface LiveStats {
  fps: number;
  latencyMs: number;
  glassToGlassMs: number;
  ep: ExecutionProvider | null;
}

/**
 * Real-time stylization of a <video> into a <canvas>. Frames are sent to the worker one
 * at a time (no backlog); each result is painted as soon as it arrives.
 */
function live(video: HTMLVideoElement, canvas: HTMLCanvasElement, opts: { maxSide?: number } = {}) {
  const maxSide = opts.maxSide ?? 256;
  let key = "raw";
  let running = false;
  let busy = false;
  let raf = 0;
  const scratch = document.createElement("canvas");
  const done: number[] = [];
  const stats: LiveStats = { fps: 0, latencyMs: 0, glassToGlassMs: 0, ep: null };
  let listener: ((s: LiveStats) => void) | null = null;
  let hasFrame = false;

  const tick = () => {
    if (!running) return;
    raf = requestAnimationFrame(tick);
    const styleId = styleFor(key);
    if (busy || !styleId || video.readyState < 2 || !video.videoWidth) return;
    busy = true;
    const captured = performance.now();
    getClient()
      .stylizeSource(styleId, video, video.videoWidth, video.videoHeight, maxSide, scratch)
      .then((res) => {
        if (!running || styleFor(key) !== styleId) return;
        canvas.width = res.width;
        canvas.height = res.height;
        canvas.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(res.pixels), res.width, res.height), 0, 0);
        hasFrame = true;
        const now = performance.now();
        done.push(now);
        while (done.length && now - done[0]! > 1000) done.shift();
        stats.fps = done.length;
        stats.latencyMs = Math.round(res.timings.totalMs);
        stats.glassToGlassMs = Math.round(now - captured);
        stats.ep = res.ep;
        listener?.({ ...stats });
      })
      .catch(() => undefined)
      .finally(() => {
        busy = false;
      });
  };

  return {
    setStyle(next: string) {
      if (next !== key) hasFrame = false;
      key = next;
      preload(next);
    },
    start() {
      if (running) return;
      running = true;
      tick();
    },
    stop() {
      running = false;
      cancelAnimationFrame(raf);
    },
    onStats(fn: ((s: LiveStats) => void) | null) {
      listener = fn;
    },
    /** True once a styled frame for the current style has been painted. */
    get ready() {
      return hasFrame && styleFor(key) !== null;
    },
    get stats() {
      return { ...stats };
    },
  };
}

// ------------------------------------------------------------------ auth ---
interface Session {
  email: string;
  access: string;
  refresh: string;
}
const SESSION_KEY = "ns.session";

function readSession(): Session | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    return raw ? (JSON.parse(raw) as Session) : null;
  } catch {
    return null;
  }
}
function writeSession(s: Session | null) {
  try {
    if (s) localStorage.setItem(SESSION_KEY, JSON.stringify(s));
    else localStorage.removeItem(SESSION_KEY);
  } catch {
    // storage unavailable: session lasts for this page only
  }
  memorySession = s;
}
let memorySession: Session | null = readSession();

const auth = {
  user: () => memorySession,
  initials(): string | null {
    const e = memorySession?.email;
    if (!e) return null;
    const name = e.split("@")[0]!.replace(/[^a-z0-9]+/gi, " ").trim();
    const parts = name.split(" ").filter(Boolean);
    return ((parts[0]?.[0] ?? "") + (parts[1]?.[0] ?? parts[0]?.[1] ?? "")).toUpperCase() || "?";
  },
  displayName(): string | null {
    const e = memorySession?.email;
    if (!e) return null;
    return e
      .split("@")[0]!
      .split(/[._-]+/)
      .filter(Boolean)
      .map((p) => p[0]!.toUpperCase() + p.slice(1))
      .join(" ");
  },
  logout: () => {
    // revoke the refresh token on the server too, so a copied token stops working
    const refresh = memorySession?.refresh;
    if (refresh)
      void fetch("/accounts/logout/", {
        method: "POST",
        keepalive: true,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refresh_token: refresh }),
      }).catch(() => undefined);
    writeSession(null);
    known.clear();
    gallery.stats = null;
  },
};

// ------------------------------------------------------------------- api ---
export class ApiFailure extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

const LOCAL = typeof location === "undefined" || ["localhost", "127.0.0.1"].includes(location.hostname);
// Visitors of the hosted site can't start Django; a free host also needs up to a minute to wake up.
const OFFLINE = LOCAL
  ? "The StarryNight backend isn't running — start Django (python manage.py runserver) and try again."
  : "The server isn't answering. It may be waking up, so try again in a minute.";

function flattenErrors(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  if (typeof b.error === "string") return b.error;
  if (typeof b.detail === "string") return b.detail;
  if (b.error && typeof b.error === "object" && typeof (b.error as { message?: unknown }).message === "string") {
    return (b.error as { message: string }).message;
  }
  const parts: string[] = [];
  for (const v of Object.values(b)) {
    if (Array.isArray(v)) parts.push(...v.map(String));
    else if (typeof v === "string") parts.push(v);
  }
  return parts.length ? parts.join(" ") : null;
}

/** Access tokens live 5 minutes; swap the refresh token for a new one (once, shared by concurrent calls). */
let refreshing: Promise<boolean> | null = null;
function refreshAccess(): Promise<boolean> {
  const s = memorySession;
  if (!s?.refresh) return Promise.resolve(false);
  refreshing ??= fetch("/accounts/login/refresh/", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ refresh: s.refresh }),
  })
    .then(async (r) => {
      if (!r.ok) {
        if (r.status === 401) {
          // refresh token expired or no longer accepted: signed out, and the page says so
          writeSession(null);
          if (typeof window !== "undefined") window.dispatchEvent(new Event("ns:signedout"));
        }
        return false;
      }
      const t = (await r.json()) as { access: string; refresh?: string };
      writeSession({ ...s, access: t.access, refresh: t.refresh ?? s.refresh });
      return true;
    })
    .catch(() => false)
    .finally(() => {
      refreshing = null;
    });
  return refreshing;
}

async function call<T>(path: string, init: RequestInit = {}, retried = false): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("Accept", "application/json");
  if (init.body && !(init.body instanceof FormData)) headers.set("Content-Type", "application/json");
  if (memorySession) headers.set("Authorization", `Bearer ${memorySession.access}`);
  let res: Response;
  try {
    res = await fetch(path, { ...init, headers });
  } catch {
    throw new ApiFailure(OFFLINE, 0);
  }
  if (res.status === 401 && !retried && memorySession && !path.includes("/accounts/login/") && (await refreshAccess())) {
    return call<T>(path, init, true);
  }
  const text = await res.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  if (!res.ok) {
    // Next's proxy answers 500 with an HTML/empty body when Django is down.
    if (body === null && res.status >= 500) throw new ApiFailure(OFFLINE, res.status);
    if (res.status === 401 && path.includes("/accounts/login/")) throw new ApiFailure("Wrong email or password.", 401);
    if (body === null && res.status === 404 && path.startsWith("/accounts/"))
      throw new ApiFailure("The sign-in server isn't available right now.", res.status);
    // The small hosted backend (ENABLE_ML=false) has no video models.
    if (body === null && res.status === 404 && (path.startsWith("/style_transfer/") || path === "/api/v2/adain/video/"))
      throw new ApiFailure("Video styling isn't available on this site. Image and webcam styles still work.", res.status);
    throw new ApiFailure(flattenErrors(body) ?? `Request failed (${res.status})`, res.status);
  }
  return body as T;
}

export interface VideoJobStatus {
  status: "queued" | "processing" | "completed" | "failed" | "cancelled";
  progress: number;
  video_url: string | null;
  error: string | null;
  style?: string;
}

/** Part of the clip to paint (seconds) and, for preset styles, how strongly. */
export interface VideoOptions {
  start?: number;
  end?: number;
  intensity?: number;
  /** clip length as the browser read it: lets the server show progress for recordings without a frame count */
  duration?: number;
}
function appendVideoOptions(form: FormData, o: VideoOptions) {
  if (o.start && o.start > 0) form.append("start", o.start.toFixed(2));
  if (o.end && o.end > 0) form.append("end", o.end.toFixed(2));
  if (o.intensity !== undefined) form.append("intensity", String(Math.max(0, Math.min(1, o.intensity))));
  if (o.duration && isFinite(o.duration)) form.append("duration", o.duration.toFixed(2));
}

let videoServer: Promise<boolean> | null = null;

const api = {
  async login(email: string, password: string) {
    const tokens = await call<{ access: string; refresh: string }>("/accounts/login/", {
      method: "POST",
      body: JSON.stringify({ username: email.trim(), password }),
    });
    writeSession({ email: email.trim().toLowerCase(), ...tokens });
    return memorySession!;
  },
  /** Google sign-in: the server says which OAuth client to use ("" = not configured). */
  googleConfig() {
    // The client ID is public, and baked in at build time so the button works without a round trip.
    const built = typeof __GOOGLE_CLIENT_ID__ === "string" ? __GOOGLE_CLIENT_ID__ : "";
    return built ? Promise.resolve({ client_id: built }) : call<{ client_id: string }>("/accounts/google/");
  },
  /** Connect Google to the signed-in password account (proves ownership of both). */
  linkGoogle(credential: string) {
    return call("/accounts/google/link/", { method: "POST", body: JSON.stringify({ credential }) });
  },
  /** Exchange a Google ID token for this app's tokens. */
  async google(credential: string) {
    const r = await call<{ access: string; refresh: string; email: string }>("/accounts/google/", {
      method: "POST",
      body: JSON.stringify({ credential }),
    });
    writeSession({ email: r.email.toLowerCase(), access: r.access, refresh: r.refresh });
    return memorySession!;
  },
  async register(email: string, password: string) {
    const e = email.trim().toLowerCase();
    await call("/accounts/register/", {
      method: "POST",
      body: JSON.stringify({ username: e, email: e, password, password_confirm: password, first_name: "", last_name: "" }),
    });
    return api.login(e, password);
  },
  forgot(email: string) {
    return call<{ message: string; uid?: string; token?: string }>("/accounts/forgot-password/", {
      method: "POST",
      body: JSON.stringify({ email: email.trim() }),
    });
  },
  reset(uid: string, token: string, password: string) {
    return call<{ message: string }>("/accounts/reset-password/", {
      method: "POST",
      body: JSON.stringify({ uid, token, password }),
    });
  },
  submitVideo(file: Blob, key: string, source = "upload", opts: VideoOptions = {}) {
    const styleId = styleFor(key);
    if (!styleId) return Promise.reject(new ApiFailure(`Unknown style ${key}`, 400));
    const form = new FormData();
    form.append("video", file, (file as File).name || "upload.mp4");
    form.append("style", styleId);
    form.append("source", source);
    appendVideoOptions(form, opts);
    return call<{ job_id: string; status: string; execution_mode: string }>("/style_transfer/webcam-video/", {
      method: "POST",
      body: form,
    });
  },
  /** Server-side AdaIN on one image (content + style). */
  adainImage(content: Blob, style: Blob, alpha = 1, maxSide = 768) {
    const form = new FormData();
    form.append("content", content, "content.jpg");
    form.append("style", style, "style.jpg");
    form.append("alpha", String(alpha));
    form.append("max_side", String(maxSide));
    return call<{ image: string; width: number; height: number; ms: number; alpha: number }>("/api/v2/adain/image/", {
      method: "POST",
      body: form,
    });
  },
  /** Server-side AdaIN video job with an uploaded style image. Progress via jobStatus(). */
  async submitAdainVideo(file: Blob, styleSrc: string | Blob, alpha = 1, source = "upload", opts: VideoOptions = {}) {
    const style = typeof styleSrc === "string" ? await dataUrlToBlob(styleSrc) : styleSrc;
    const form = new FormData();
    form.append("video", file, (file as File).name || "upload.mp4");
    form.append("style", style, "style.jpg");
    form.append("alpha", String(Math.max(0, Math.min(1, alpha))));
    form.append("source", source);
    appendVideoOptions(form, { start: opts.start, end: opts.end, duration: opts.duration });
    return call<{ job_id: string; status: string; execution_mode: string }>("/api/v2/adain/video/", {
      method: "POST",
      body: form,
    });
  },
  /** Asked before uploading, because a clip can take minutes to send to a server that can't paint it. */
  videoOnServer(): Promise<boolean> {
    videoServer ??= fetch("/style_transfer/webcam-styles/", { signal: AbortSignal.timeout(5000), headers: { Accept: "application/json" } })
      .then((r) => r.ok && (r.headers.get("content-type") ?? "").includes("json"))
      .catch(() => false)
      .then((yes) => {
        if (!yes) videoServer = null; // it may be starting up: ask again next time
        return yes;
      });
    return videoServer;
  },
  /** Tell the server to stop a render the page has replaced (best effort). */
  cancelJob(jobId: string) {
    return call(`/style_transfer/video-cancel/${encodeURIComponent(jobId)}/`, { method: "POST" }).catch(() => undefined);
  },
  jobStatus(jobId: string) {
    return call<VideoJobStatus>(`/style_transfer/video-status/${encodeURIComponent(jobId)}/`);
  },
  /** Poll until the job finishes. `onProgress` gets 0–100. Resolves with the video URL. */
  async waitForJob(jobId: string, onProgress: (pct: number, status: string) => void, isCancelled: () => boolean) {
    for (;;) {
      if (isCancelled()) throw new ApiFailure("cancelled", 0);
      const s = await api.jobStatus(jobId);
      const pct = Math.max(0, Math.min(100, Number(s.progress) || 0));
      onProgress(pct, s.status);
      if (s.status === "completed" && s.video_url) return s.video_url;
      if (s.status === "failed") throw new ApiFailure(s.error || "Video processing failed.", 500);
      if (s.status === "cancelled") throw new ApiFailure("cancelled", 0);
      await new Promise((r) => setTimeout(r, 1200));
    }
  },
};

// --------------------------------------------------------------- gallery ---
/**
 * The design's gallery list (`W` in the page). Signed in → stored on the server (Django `Artwork`, cloud/disk
 * storage, likes, views, public share links). Signed out → IndexedDB in this browser; those works are
 * uploaded automatically the next time the gallery loads while signed in.
 */
export interface Work {
  id: string;
  t: string;
  s: string;
  type: "image" | "video" | "webcam";
  ic?: string;
  pill?: string;
  likes: number;
  views: number;
  fav: boolean;
  age?: string;
  src?: string;
  video?: string;
  vid?: Blob;
  pre?: boolean;
  dur?: string;
  savedAt?: number;
  k?: string;
  sid?: number; // server id
  token?: string | null; // share token
  liked?: boolean; // like state the server last confirmed
  owner?: string; // offline copies only: whose work this is
}
interface ServerWork {
  id: number;
  title: string;
  kind: Work["type"];
  style: string;
  media_url: string;
  poster_url: string | null;
  duration: string;
  likes: number;
  views: number;
  liked?: boolean;
  created_at: string;
  client_id?: string;
  share_token?: string | null;
  owner?: { name: string };
}
export interface GalleryStats {
  works: number;
  views: number;
  favorites: number;
  used_bytes: number;
  quota_bytes: number;
}

const DB_NAME = "neural-style";
const STORE = "works";
function db(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "id" });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await db();
  return new Promise((resolve, reject) => {
    const r = fn(d.transaction(STORE, mode).objectStore(STORE));
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
const local = {
  async all(): Promise<Work[]> {
    try {
      return await tx<Work[]>("readonly", (s) => s.getAll() as IDBRequest<Work[]>);
    } catch {
      return [];
    }
  },
  async put(w: Work) {
    try {
      const rest: Partial<Work> = { ...w, savedAt: w.savedAt ?? Date.now() };
      delete rest.sid; // server fields don't belong in the offline copy
      delete rest.token;
      delete rest.liked;
      rest.owner = rest.owner ?? memorySession?.email;
      await tx("readwrite", (s) => s.put(rest));
    } catch {
      // storage unavailable: work stays in memory for this session
    }
  },
  async del(id: string) {
    try {
      await tx("readwrite", (s) => s.delete(id));
    } catch {
      // ignore
    }
  },
};

const KIND_UI: Record<Work["type"], { ic: string; pill: string }> = {
  image: { ic: "brush", pill: "Image" },
  video: { ic: "movie", pill: "Video" },
  webcam: { ic: "videocam", pill: "Webcam" },
};

function fromServer(a: ServerWork): Work {
  const isImage = a.kind === "image";
  return {
    id: a.client_id || `a${a.id}`,
    sid: a.id,
    t: a.title,
    s: a.style || "starry",
    type: a.kind,
    ...KIND_UI[a.kind],
    likes: a.likes,
    views: a.views,
    fav: !!a.liked,
    liked: !!a.liked,
    age: new Date(a.created_at).toLocaleDateString(),
    src: (isImage ? a.media_url : a.poster_url) ?? a.media_url,
    video: isImage ? undefined : a.media_url,
    pre: true,
    dur: a.duration || undefined,
    savedAt: Date.parse(a.created_at),
    token: a.share_token ?? null,
  };
}

async function toBlob(src: string): Promise<Blob> {
  return src.startsWith("data:") ? dataUrlToBlob(src) : (await fetch(src)).blob();
}

/** id → server copy, so remove(id) / share() can find the server record the page doesn't know about. */
const known = new Map<string, Work>();
let owner: string | null = null;
const saving = new Map<string, Promise<Work>>();

async function upload(w: Work): Promise<Work> {
  const form = new FormData();
  const isImage = w.type === "image";
  const media = w.vid ?? (isImage && w.src ? await toBlob(w.src) : null);
  if (!media) throw new ApiFailure("Nothing to upload for this work.", 400);
  const ext = media.type.includes("webm") ? "webm" : media.type.includes("mp4") ? "mp4" : media.type.includes("png") ? "png" : "jpg";
  form.append("media", media, `work.${ext}`);
  if (!isImage && w.src?.startsWith("data:")) form.append("poster", await dataUrlToBlob(w.src), "poster.jpg");
  form.append("kind", w.type);
  form.append("title", w.t);
  form.append("style", w.s ?? "");
  if (w.dur) form.append("duration", w.dur);
  form.append("client_id", w.id);
  return fromServer(await call<ServerWork>("/api/v2/gallery/", { method: "POST", body: form }));
}

const gallery = {
  stats: null as GalleryStats | null,
  /** Whose gallery `load()` last returned ("" = this browser only). */
  get owner() {
    return owner;
  },
  async load(): Promise<Work[]> {
    const email = memorySession?.email ?? "";
    owner = email;
    // never show (or upload) a work that belongs to someone else who used this browser
    const mine = (w: Work) => !w.owner || w.owner === email;
    const offline = (await local.all()).filter(mine).sort((a, b) => (b.savedAt ?? 0) - (a.savedAt ?? 0));
    if (!email) {
      gallery.stats = null;
      known.clear();
      return offline;
    }
    // works saved while signed out (or when the server was unreachable) move to the account
    for (const w of offline) {
      try {
        await upload(w);
        await local.del(w.id);
      } catch (e) {
        if (e instanceof ApiFailure && e.status === 413) break; // quota full: keep them local
      }
    }
    try {
      const res = await call<{ works: ServerWork[]; stats: GalleryStats }>("/api/v2/gallery/");
      gallery.stats = res.stats;
      known.clear();
      const works = res.works.map(fromServer);
      works.forEach((w) => known.set(w.id, w));
      const pending = (await local.all()).filter((w) => mine(w) && !known.has(w.id));
      return [...pending, ...works];
    } catch {
      return offline; // backend down: show what this browser has
    }
  },
  /** Called by the page after saving or liking a work. Mutates `w` with the server's answer. */
  save(w: Work): Promise<Work> {
    const p = gallery.write(w).finally(() => saving.delete(w.id));
    saving.set(w.id, p);
    return p;
  },
  async write(w: Work): Promise<Work> {
    if (!memorySession) {
      await local.put(w);
      return w;
    }
    try {
      const prev = w.sid ? w : known.get(w.id);
      if (!prev?.sid) {
        const saved = await upload(w);
        Object.assign(w, { sid: saved.sid, token: saved.token, liked: false, video: saved.video ?? w.video });
        known.set(w.id, w);
        void refreshStats();
      }
      if (w.sid && w.fav !== !!w.liked) {
        const r = await call<{ liked: boolean; likes: number }>(`/api/v2/gallery/${w.sid}/like/`, { method: "POST" });
        Object.assign(w, { liked: r.liked, fav: r.liked, likes: r.likes });
      }
    } catch (e) {
      if (!w.sid) await local.put(w); // keep it; uploaded on the next load
      window.dispatchEvent(new CustomEvent("ns:gallery-error", { detail: e instanceof Error ? e.message : String(e) }));
    }
    return w;
  },
  async remove(id: string) {
    await local.del(id);
    const w = known.get(id);
    if (w?.sid && memorySession) {
      known.delete(id);
      try {
        await call(`/api/v2/gallery/${w.sid}/`, { method: "DELETE" });
      } catch (e) {
        window.dispatchEvent(new CustomEvent("ns:gallery-error", { detail: e instanceof Error ? e.message : String(e) }));
      }
      void refreshStats();
    }
  },
  /** Public link for a work (uploads it first if needed). Needs an account. */
  async share(w: Work): Promise<string> {
    if (!memorySession) throw new ApiFailure("Sign in to share your work.", 401);
    await saving.get(w.id);
    if (!w.sid) {
      const k = known.get(w.id);
      if (k?.sid) w.sid = k.sid;
      else Object.assign(w, await upload(w), { id: w.id, src: w.src });
      known.set(w.id, w);
    }
    const r = await call<{ token: string }>(`/api/v2/gallery/${w.sid}/share/`, { method: "POST" });
    w.token = r.token;
    return `${location.origin}/s/${r.token}/`;
  },
  async unshare(w: Work) {
    if (w.sid) await call(`/api/v2/gallery/${w.sid}/share/`, { method: "DELETE" });
    w.token = null;
  },
  /** A work someone shared (public, no login). null if the link was removed. */
  async shared(token: string): Promise<(Work & { by?: string }) | null> {
    try {
      const a = await call<ServerWork>(`/api/v2/share/${encodeURIComponent(token)}/`);
      return { ...fromServer(a), id: token, by: a.owner?.name };
    } catch {
      return null;
    }
  },
};

async function refreshStats() {
  try {
    gallery.stats = (await call<{ stats: GalleryStats }>("/api/v2/gallery/?sort=newest")).stats;
  } catch {
    // keep the last numbers
  }
}

// -------------------------------------------------------------- sessions ---
/**
 * Automatic history of what was rendered in the image studio, so an unsaved result isn't lost.
 * Entries are scoped to their owner: a signed-in user's email, or "this tab" for a guest, so the
 * next person on a shared computer never sees them. Also keeps each saved work's ingredients
 * (original photo + style) for "Edit (repaint)".
 */
export interface Recipe {
  content: string;
  style: string;
  styleRef?: string;
  intensity: number;
}
export interface SessionEntry extends Recipe {
  id: string;
  label: string;
  thumb: string;
  at: number;
  owner?: string;
  /** "video" entries keep the clip itself, the trim and (once rendered) the result. */
  kind?: "image" | "video";
  file?: Blob;
  fileName?: string;
  start?: number;
  end?: number;
  result?: Blob;
}
const SESSION_LIMIT = 20;
const VIDEO_SESSION_LIMIT = 6; // clips are big: keep fewer of them
const kindOf = (e: { kind?: string }) => (e.kind === "video" ? "video" : "image");

function historyDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("neural-style-sessions", 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore("items", { keyPath: "key" });
      req.result.createObjectStore("recipes", { keyPath: "id" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function htx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await historyDb();
  return new Promise((resolve, reject) => {
    const r = fn(d.transaction(store, mode).objectStore(store));
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

function guestOwner(): string {
  try {
    let id = sessionStorage.getItem("ns.guest");
    if (!id) sessionStorage.setItem("ns.guest", (id = `guest:${Math.random().toString(36).slice(2)}`));
    return id;
  } catch {
    return "guest:memory";
  }
}
const historyOwner = () => memorySession?.email ?? guestOwner();
type Stored = SessionEntry & { key: string; owner: string };

async function historyAll(): Promise<Stored[]> {
  try {
    const all = await htx<Stored[]>("items", "readonly", (s) => s.getAll() as IDBRequest<Stored[]>);
    return all.sort((a, b) => b.at - a.at);
  } catch {
    return [];
  }
}

const sessions = {
  async list(kind: "image" | "video" = "image"): Promise<SessionEntry[]> {
    const who = historyOwner();
    return (await historyAll()).filter((e) => e.owner === who && kindOf(e) === kind);
  },
  /** Add or update (same id = same photo + style). */
  async add(entry: SessionEntry) {
    const who = historyOwner();
    try {
      await htx("items", "readwrite", (s) => s.put({ ...entry, owner: who, key: `${who}|${entry.id}` }));
      const all = await historyAll();
      const mine = all.filter((e) => e.owner === who);
      const stale = [
        ...mine.filter((e) => kindOf(e) === "image").slice(SESSION_LIMIT),
        ...mine.filter((e) => kindOf(e) === "video").slice(VIDEO_SESSION_LIMIT),
        ...all.filter((e) => e.owner.startsWith("guest:") && Date.now() - e.at > 86_400_000),
      ];
      for (const e of stale) await htx("items", "readwrite", (s) => s.delete(e.key));
    } catch {
      // storage unavailable or full: history is best-effort
    }
  },
  async remove(id: string) {
    try {
      await htx("items", "readwrite", (s) => s.delete(`${historyOwner()}|${id}`));
    } catch {
      // ignore
    }
  },
  /** After sign-in, this tab's guest history becomes the user's. */
  async claim() {
    const guest = guestOwner();
    if (!memorySession) return;
    for (const e of (await historyAll()).filter((x) => x.owner === guest)) {
      await sessions.add(e);
      await htx("items", "readwrite", (s) => s.delete(e.key)).catch(() => undefined);
    }
  },
  async keepRecipe(id: string, recipe: Recipe) {
    try {
      await htx("recipes", "readwrite", (s) => s.put({ ...recipe, id }));
    } catch {
      // Edit falls back to repainting the saved picture
    }
  },
  async recipe(id: string): Promise<Recipe | null> {
    try {
      return (await htx<Recipe | undefined>("recipes", "readonly", (s) => s.get(id))) ?? null;
    } catch {
      return null;
    }
  },
};

// ------------------------------------------------------------- webrtc ---
/**
 * Live server-side stylization over WebRTC (GP2 feature 2). The camera track goes to Django
 * (aiortc), which sends stylized frames back on a second track. Signalling runs over the Channels
 * WebSocket /ws/live/.
 *
 * Latency figures come from WebRTC's own measurements (RTCPeerConnection.getStats) plus the
 * server's per-frame timing. `latencyMs` = network round trip + server pipeline. `glassToGlassMs`
 * = encode + round trip + server pipeline + jitter buffer + decode.
 */
export interface RtcStats {
  fps: number;
  side: number;
  inferMs: number;
  pipelineMs: number;
  queueMs: number;
  dropped: number;
  received: number;
  rttMs: number;
  encodeMs: number;
  jitterBufferMs: number;
  decodeMs: number;
  recvFps: number;
  latencyMs: number;
  glassToGlassMs: number;
  style: string;
}
type RtcState = "connecting" | "live" | "failed" | "closed";

function liveSocketUrl(): string {
  const env = (window as unknown as { NS_LIVE_URL?: string }).NS_LIVE_URL;
  const base = env ?? `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws/live/`;
  return memorySession ? `${base}?token=${encodeURIComponent(memorySession.access)}` : base;
}

function waitIce(pc: RTCPeerConnection, ms = 3000): Promise<void> {
  if (pc.iceGatheringState === "complete") return Promise.resolve();
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    pc.addEventListener("icegatheringstatechange", () => {
      if (pc.iceGatheringState === "complete") {
        clearTimeout(t);
        resolve();
      }
    });
  });
}

async function connectLive(source: MediaStream, opts: { key: string; alpha: number; temporal?: boolean; width?: number }) {
  if (typeof RTCPeerConnection === "undefined") throw new ApiFailure("WebRTC isn't supported in this browser.", 0);
  const track = source.getVideoTracks()[0];
  if (!track) throw new ApiFailure("Start the camera first.", 0);
  const toServerStyle = (key: string) => (key === "raw" ? "raw" : styleFor(key) ?? "starry-night");

  const ws = new WebSocket(liveSocketUrl());
  const remoteStream = new MediaStream();
  const stats: RtcStats = {
    fps: 0, side: 0, inferMs: 0, pipelineMs: 0, queueMs: 0, dropped: 0, received: 0, rttMs: 0, encodeMs: 0,
    jitterBufferMs: 0, decodeMs: 0, recvFps: 0, latencyMs: 0, glassToGlassMs: 0, style: toServerStyle(opts.key),
  };
  let statsCb: ((s: RtcStats) => void) | null = null;
  let stateCb: ((s: RtcState, message?: string) => void) | null = null;
  let state: RtcState = "connecting";
  let pc: RTCPeerConnection | null = null;
  let poll = 0;
  let gotFrame = false;
  const setState = (s: RtcState, message?: string) => {
    if (state === "closed" || state === s) return;
    state = s;
    stateCb?.(s, message);
  };
  const send = (m: object) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(m));

  const answered = new Promise<void>((resolve, reject) => {
    const fail = (msg: string) => {
      reject(new ApiFailure(msg, 0));
      setState("failed", msg);
    };
    const timer = setTimeout(() => fail("The live server didn't answer in time."), 20000);
    ws.onerror = () => fail("Can't reach the live server — is Django running?");
    ws.onclose = () => {
      clearTimeout(timer);
      if (state !== "closed") fail("The live connection closed.");
    };
    ws.onmessage = async (ev) => {
      const m = JSON.parse(String(ev.data)) as { type: string; [k: string]: unknown };
      if (m.type === "hello") {
        pc = new RTCPeerConnection({ iceServers: (m.iceServers as RTCIceServer[]) ?? [] });
        const sender = pc.addTrack(track, source);
        const w = track.getSettings().width ?? 0;
        const target = opts.width ?? 640;
        if (w > target) {
          const p = sender.getParameters();
          p.encodings = [{ ...(p.encodings?.[0] ?? {}), scaleResolutionDownBy: w / target, maxFramerate: 30 }];
          await sender.setParameters(p).catch(() => undefined);
        }
        pc.ontrack = (e) => {
          remoteStream.addTrack(e.track);
          e.track.addEventListener("unmute", () => {
            gotFrame = true;
            setState("live");
          });
        };
        pc.onconnectionstatechange = () => {
          if (pc && (pc.connectionState === "failed" || pc.connectionState === "disconnected")) fail("The live connection dropped.");
        };
        await pc.setLocalDescription(await pc.createOffer());
        await waitIce(pc);
        send({ type: "offer", sdp: pc.localDescription!.sdp, style: toServerStyle(opts.key), alpha: opts.alpha, temporal: opts.temporal ?? true });
      } else if (m.type === "answer" && pc) {
        clearTimeout(timer);
        await pc.setRemoteDescription({ type: "answer", sdp: m.sdp as string });
        resolve();
      } else if (m.type === "stats") {
        Object.assign(stats, {
          fps: m.fps, side: m.side, inferMs: m.inferMs, pipelineMs: m.pipelineMs, queueMs: m.queueMs,
          dropped: m.dropped, received: m.received, style: m.style,
        });
      } else if (m.type === "error") {
        if (m.code === "busy" || !pc) fail(String(m.message));
        else window.dispatchEvent(new CustomEvent("ns:live-error", { detail: String(m.message) }));
      }
    };
  });

  const prev = { enc: 0, encN: 0, jb: 0, jbN: 0, dec: 0, decN: 0 };
  const sample = async () => {
    if (!pc) return;
    const report = await pc.getStats();
    report.forEach((r: Record<string, unknown>) => {
      const n = (k: string) => Number(r[k] ?? 0);
      if (r.type === "candidate-pair" && (r.nominated || r.selected) && r.currentRoundTripTime !== undefined) {
        stats.rttMs = Math.round(n("currentRoundTripTime") * 1000);
      } else if (r.type === "outbound-rtp" && r.kind === "video" && n("framesEncoded") > prev.encN) {
        stats.encodeMs = ((n("totalEncodeTime") - prev.enc) / (n("framesEncoded") - prev.encN)) * 1000;
        prev.enc = n("totalEncodeTime");
        prev.encN = n("framesEncoded");
      } else if (r.type === "inbound-rtp" && r.kind === "video") {
        stats.recvFps = Math.round(n("framesPerSecond"));
        if (n("jitterBufferEmittedCount") > prev.jbN) {
          stats.jitterBufferMs = ((n("jitterBufferDelay") - prev.jb) / (n("jitterBufferEmittedCount") - prev.jbN)) * 1000;
          prev.jb = n("jitterBufferDelay");
          prev.jbN = n("jitterBufferEmittedCount");
        }
        if (n("framesDecoded") > prev.decN) {
          stats.decodeMs = ((n("totalDecodeTime") - prev.dec) / (n("framesDecoded") - prev.decN)) * 1000;
          prev.dec = n("totalDecodeTime");
          prev.decN = n("framesDecoded");
        }
      }
    });
    stats.latencyMs = Math.round(stats.rttMs + stats.pipelineMs);
    stats.glassToGlassMs = Math.round(stats.encodeMs + stats.rttMs + stats.pipelineMs + stats.jitterBufferMs + stats.decodeMs);
    if (gotFrame) statsCb?.({ ...stats });
  };

  await answered;
  poll = window.setInterval(() => void sample().catch(() => undefined), 1000);

  return {
    remoteStream,
    get ready() {
      return gotFrame && state === "live";
    },
    get state() {
      return state;
    },
    get stats() {
      return { ...stats };
    },
    setStyle(key: string) {
      stats.style = toServerStyle(key);
      send({ type: "style", style: stats.style });
    },
    setAlpha(alpha: number) {
      send({ type: "config", alpha: Math.max(0, Math.min(1, alpha)) });
    },
    setTemporal(on: boolean) {
      send({ type: "config", temporal: on });
    },
    /** Custom painting → server-side AdaIN for the live stream. */
    setStyleImage(dataUrl: string) {
      send({ type: "style_image", image: dataUrl });
    },
    onStats(fn: ((s: RtcStats) => void) | null) {
      statsCb = fn;
    },
    onState(fn: ((s: RtcState, message?: string) => void) | null) {
      stateCb = fn;
    },
    close() {
      clearInterval(poll);
      setState("closed");
      send({ type: "bye" });
      ws.close();
      pc?.close();
      remoteStream.getTracks().forEach((t) => t.stop());
    },
  };
}
export type LiveSession = Awaited<ReturnType<typeof connectLive>>;
const rtc = { connect: connectLive };

const NS = { styleFor, stylizeImage, stylizeCustom, stylizeVideo, preload, live, rtc, api, auth, gallery,
  sessions, ApiFailure, StyleError };
declare global {
  interface Window {
    NS: typeof NS;
  }
}
window.NS = NS;
export default NS;
