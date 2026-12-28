import { describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { fromHex, loadSnapshot, saveSnapshot } from "./snapshots";

const env = { SUPABASE_URL: "https://db.example", SUPABASE_SERVICE_ROLE_KEY: "service" };
const reply = (body: unknown, status = 200) => vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

describe("board backups", () => {
  it("restores exactly what was saved", async () => {
    const doc = new Y.Doc();
    doc.getMap("nodes").set("a", "star");
    let stored = "";
    await saveSnapshot(env, "room", doc, (async (_u: URL, init: RequestInit) => {
      stored = JSON.parse(String(init.body)).state;
      return new Response(null, { status: 201 });
    }) as unknown as typeof fetch);

    const restored = await loadSnapshot(env, "room", reply([{ state: stored }]));
    expect(restored!.getMap("nodes").get("a")).toBe("star");
  });

  it("asks for the newest backup of this room only", async () => {
    const f = reply([]);
    await expect(loadSnapshot(env, "room-1", f)).resolves.toBeNull();
    const url = (f as unknown as ReturnType<typeof vi.fn>).mock.calls[0]![0] as URL;
    expect(Object.fromEntries(url.searchParams)).toEqual({ room_id: "eq.room-1", select: "state", order: "created_at.desc", limit: "1" });
  });

  it("lets people in when the backup is unreachable or damaged", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(loadSnapshot(env, "room", reply({}, 500))).resolves.toBeNull();
    await expect(loadSnapshot(env, "room", reply([{ state: "\\xzz" }]))).resolves.toBeNull();
    expect(() => fromHex("\\x1")).toThrow();
    log.mockRestore();
  });
});
