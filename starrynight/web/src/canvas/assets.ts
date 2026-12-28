/**
 * Pictures on the board (T3.2).
 *
 * With Supabase, files go to the private `board-assets` bucket and the board stores
 * `storage:<room>/<asset>.<ext>`; everyone in the room resolves that to a short-lived signed URL.
 * Without Supabase (local demo), a shrunken copy is embedded in the shared document itself, so
 * it reaches everyone through the sync server and no other service is needed.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { fitWithin } from "@/ml/tensor";

export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
export const MAX_FILE_BYTES = 10 * 1024 * 1024; // same limit as the storage bucket
/** Embedded pictures travel inside sync messages (1 MB limit) and stay in the board's history. */
export const EMBED_MAX_BYTES = 240 * 1024;
const BUCKET = "board-assets";
const STORAGE = "storage:";
const SIGNED_URL_SECONDS = 3600;

export interface SavedAsset {
  src: string;
  assetId: string;
}

export interface AssetStore {
  /** Longest side worth keeping, in px. */
  readonly maxSide: number;
  readonly maxBytes: number;
  save(blob: Blob, width: number, height: number): Promise<SavedAsset>;
  /** A URL an <img> can show. */
  resolve(src: string): Promise<string>;
  toDataUrl(src: string): Promise<string>;
}

export class AssetError extends Error {}

/** Shared documents can be written by any editor, so only pictures we could have made are ever loaded. */
const EMBEDDED_RE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
export const isEmbeddedImage = (src: unknown): boolean => typeof src === "string" && EMBEDDED_RE.test(src);

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result as string);
    r.onerror = () => reject(new AssetError("That picture could not be read."));
    r.readAsDataURL(blob);
  });
}

const newId = () => crypto.randomUUID();

export function embeddedStore(): AssetStore {
  const resolve = async (src: string) => {
    if (!isEmbeddedImage(src)) throw new AssetError("This picture isn't available here.");
    return src;
  };
  return {
    maxSide: 1024,
    maxBytes: EMBED_MAX_BYTES,
    save: async (blob) => ({ src: await blobToDataUrl(blob), assetId: newId() }),
    resolve,
    toDataUrl: resolve,
  };
}

export function supabaseStore(supabase: SupabaseClient, roomId: string, userId: string): AssetStore {
  const signed = new Map<string, { url: Promise<string>; until: number }>();
  const bucket = () => supabase.storage.from(BUCKET);

  const resolve = (src: string): Promise<string> => {
    if (isEmbeddedImage(src)) return Promise.resolve(src);
    const path = src.startsWith(STORAGE) ? src.slice(STORAGE.length) : "";
    if (!path.startsWith(`${roomId}/`)) return Promise.reject(new AssetError("This picture isn't available here."));
    const hit = signed.get(path);
    if (hit && hit.until > Date.now()) return hit.url;
    const url = bucket()
      .createSignedUrl(path, SIGNED_URL_SECONDS)
      .then(({ data, error }) => {
        if (error || !data) throw new AssetError("This picture could not be loaded.");
        return data.signedUrl;
      });
    signed.set(path, { url, until: Date.now() + (SIGNED_URL_SECONDS - 300) * 1000 });
    url.catch(() => signed.delete(path));
    return url;
  };

  return {
    maxSide: 2048,
    maxBytes: MAX_FILE_BYTES,
    resolve,
    async save(blob, width, height) {
      const assetId = newId();
      const ext = blob.type === "image/png" ? "png" : blob.type === "image/webp" ? "webp" : "jpg";
      const path = `${roomId}/${assetId}.${ext}`;
      const up = await bucket().upload(path, blob, { contentType: blob.type, cacheControl: "31536000" });
      if (up.error) throw new AssetError("The picture could not be uploaded. Check that you can edit this board.");
      const row = await supabase.from("board_assets").insert({
        id: assetId,
        room_id: roomId,
        storage_path: path,
        width,
        height,
        mime_type: blob.type,
        uploaded_by: userId,
      });
      if (row.error) {
        await bucket().remove([path]); // don't leave a file nobody can find
        throw new AssetError("The picture could not be saved to this board.");
      }
      return { src: STORAGE + path, assetId };
    },
    async toDataUrl(src) {
      if (isEmbeddedImage(src)) return src;
      const res = await fetch(await resolve(src));
      if (!res.ok) throw new AssetError("This picture could not be loaded.");
      return blobToDataUrl(await res.blob());
    },
  };
}

export function checkFile(file: Pick<File, "type" | "size">): string | null {
  if (!(IMAGE_TYPES as readonly string[]).includes(file.type)) return "Use a PNG, JPG or WebP picture.";
  if (file.size > MAX_FILE_BYTES) return "That picture is over 10 MB. Use a smaller one.";
  return null;
}

type Encode = (canvas: HTMLCanvasElement, type: string, quality?: number) => Promise<Blob>;

/** Encode a canvas small enough for the store: lower the quality first, then the size. */
export async function encodeForStore(
  source: HTMLCanvasElement,
  store: Pick<AssetStore, "maxSide" | "maxBytes">,
  encode: Encode,
): Promise<{ blob: Blob; width: number; height: number }> {
  let maxSide = store.maxSide;
  for (let round = 0; round < 6; round++) {
    const { width, height } = fitWithin(source.width, source.height, maxSide, 1);
    let canvas = source;
    if (width !== source.width || height !== source.height) {
      canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      canvas.getContext("2d")!.drawImage(source, 0, 0, width, height);
    }
    for (const quality of [0.9, 0.75, 0.6]) {
      let blob = await encode(canvas, "image/webp", quality);
      // Safari can't write WebP and silently returns a PNG
      if (blob.type !== "image/webp" && blob.size > store.maxBytes) blob = await encode(canvas, "image/jpeg", quality);
      if (blob.size <= store.maxBytes) return { blob, width, height };
    }
    maxSide = Math.floor(Math.max(width, height) * 0.7);
  }
  throw new AssetError("That picture is too detailed to add. Use a smaller one.");
}

/** Read, shrink and store a picture the user picked, dropped or pasted. */
export async function importImage(file: File, store: AssetStore, encode: Encode) {
  const problem = checkFile(file);
  if (problem) throw new AssetError(problem);
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    throw new AssetError("This browser can't read that picture. Use a PNG, JPG or WebP file.");
  }
  const { width, height } = fitWithin(bitmap.width, bitmap.height, store.maxSide, 1);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  const encoded = await encodeForStore(canvas, store, encode);
  return { ...(await store.save(encoded.blob, encoded.width, encoded.height)), width: encoded.width, height: encoded.height };
}
