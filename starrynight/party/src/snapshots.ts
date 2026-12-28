/** Board backups in Supabase `board_snapshots` (ARCHITECTURE_SPEC §5). Server only: uses the service role key. */
import * as Y from "yjs";
import type { AuthEnv } from "./auth";

const headers = (env: AuthEnv) => ({
  apikey: env.SUPABASE_SERVICE_ROLE_KEY!,
  Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
  "Content-Type": "application/json",
});

// PostgREST reads and writes bytea as a "\\x..." hex string.
export function toHex(bytes: Uint8Array): string {
  let hex = "";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return `\\x${hex}`;
}

export function fromHex(value: string): Uint8Array {
  const hex = value.replace(/^\\x/, "");
  if (hex.length % 2 || /[^0-9a-f]/i.test(hex)) throw new Error("not a hex value");
  return Uint8Array.from({ length: hex.length / 2 }, (_, i) => parseInt(hex.slice(i * 2, i * 2 + 2), 16));
}

export async function saveSnapshot(env: AuthEnv, roomId: string, doc: Y.Doc, fetchImpl: typeof fetch = fetch): Promise<void> {
  const res = await fetchImpl(new URL("/rest/v1/board_snapshots", env.SUPABASE_URL), {
    method: "POST",
    headers: { ...headers(env), Prefer: "return=minimal" },
    body: JSON.stringify({ room_id: roomId, state: toHex(Y.encodeStateAsUpdate(doc)) }),
  });
  if (!res.ok) console.error(`board backup failed for ${roomId}: HTTP ${res.status}`);
}

/** The newest backup of a room, or null when there is none. A failed lookup must not stop people joining. */
export async function loadSnapshot(env: AuthEnv, roomId: string, fetchImpl: typeof fetch = fetch): Promise<Y.Doc | null> {
  try {
    const url = new URL("/rest/v1/board_snapshots", env.SUPABASE_URL);
    url.search = new URLSearchParams({
      room_id: `eq.${roomId}`,
      select: "state",
      order: "created_at.desc",
      limit: "1",
    }).toString();
    const res = await fetchImpl(url, { headers: headers(env) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const [row] = (await res.json()) as Array<{ state: string }>;
    if (!row) return null;
    const doc = new Y.Doc();
    Y.applyUpdate(doc, fromHex(row.state));
    return doc;
  } catch (err) {
    console.error(`board backup could not be read for ${roomId}`, err);
    return null;
  }
}
