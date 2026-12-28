/**
 * Board rooms (T2.2): thin wrapper over the Supabase functions from
 * supabase/migrations/20261025000001_whiteboard_core.sql. The database decides who may do what;
 * this file only calls it and turns its error codes into sentences.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Role } from "@/contracts/board";

export interface Room {
  id: string;
  name: string;
  hasPasscode: boolean;
  isOwner: boolean;
}

export interface Member {
  id: string;
  name: string;
  role: Role;
}

export type RoomErrorCode = "passcode_needed" | "not_found" | "signed_out" | "invalid" | "failed";

export class RoomError extends Error {
  constructor(
    readonly code: RoomErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "RoomError";
  }
}

const ROOM_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function roomError(raw: { message?: string; code?: string } | null): RoomError {
  const m = raw?.message ?? "";
  if (m.includes("invalid_passcode_length")) return new RoomError("invalid", "A passcode needs 4 to 64 characters.");
  if (m.includes("invalid_passcode")) return new RoomError("passcode_needed", "That passcode is not right.");
  if (m.includes("too_many_attempts")) return new RoomError("passcode_needed", "Too many wrong passcodes. Wait 10 minutes and try again.");
  if (m.includes("room_not_found")) return new RoomError("not_found", "There is no board with this code.");
  if (m.includes("not_authenticated") || /jwt/i.test(m)) return new RoomError("signed_out", "Sign in again to continue.");
  if (m.includes("forbidden")) return new RoomError("invalid", "Only the owner can change what people may do.");
  if (m.includes("rooms_name_check")) return new RoomError("invalid", "A board name needs 1 to 80 characters.");
  return new RoomError("failed", "The board service didn't answer. Check your connection and try again.");
}

/** Accepts a board code or a whole pasted link. */
export function parseRoomCode(input: string): string | null {
  const last = input.trim().split(/[?#]/)[0]!.replace(/\/+$/, "").split("/").pop() ?? "";
  return ROOM_ID.test(last) ? last.toLowerCase() : null;
}

export function createRoomsApi(supabase: SupabaseClient) {
  return {
    async create(input: { name: string; passcode?: string; guestsCanEdit: boolean }): Promise<string> {
      const { data, error } = await supabase.rpc("create_room", {
        p_name: input.name.trim(),
        p_passcode: input.passcode ? input.passcode : null,
        p_default_role: input.guestsCanEdit ? "editor" : "viewer",
      });
      if (error || typeof data !== "string") throw roomError(error);
      return data;
    },

    /** Join (or re-enter) a board. Returns the caller's role. */
    async join(roomId: string, passcode?: string): Promise<Role> {
      const { data, error } = await supabase.rpc("join_room", { p_room_id: roomId, p_passcode: passcode ? passcode : null });
      if (error) throw roomError(error);
      if (!data) throw roomError({ message: "invalid_passcode" }); // the database answers null for a wrong passcode
      return data as Role;
    },

    async name(roomId: string): Promise<string | null> {
      const { data } = await supabase.from("rooms").select("name").eq("id", roomId).maybeSingle();
      return (data as { name: string } | null)?.name ?? null;
    },

    /** Everyone on a board, the owner first. */
    async members(roomId: string): Promise<Member[]> {
      const { data, error } = await supabase.from("room_members").select("user_id, role").eq("room_id", roomId).order("user_id");
      if (error) throw roomError(error);
      const rows = data as Array<{ user_id: string; role: Role }>;
      const { data: people } = await supabase
        .from("profiles")
        .select("id, display_name")
        .in("id", rows.map((r) => r.user_id));
      const names = new Map((people as Array<{ id: string; display_name: string }> | null)?.map((p) => [p.id, p.display_name]));
      return rows
        .map((r) => ({ id: r.user_id, name: names.get(r.user_id) || "Someone", role: r.role }))
        .sort((a, b) => Number(b.role === "owner") - Number(a.role === "owner") || a.name.localeCompare(b.name));
    },

    async setRole(roomId: string, memberId: string, role: Role): Promise<void> {
      const { error } = await supabase.rpc("set_member_role", { p_room_id: roomId, p_user_id: memberId, p_role: role });
      if (error) throw roomError(error);
    },

    /** Boards the signed-in person belongs to, newest first. */
    async mine(userId: string): Promise<Room[]> {
      const { data, error } = await supabase
        .from("rooms")
        .select("id, name, owner_id, has_passcode")
        .order("updated_at", { ascending: false })
        .limit(50);
      if (error) throw roomError(error);
      return (data as Array<{ id: string; name: string; owner_id: string; has_passcode: boolean }>).map((r) => ({
        id: r.id,
        name: r.name,
        hasPasscode: r.has_passcode,
        isOwner: r.owner_id === userId,
      }));
    },
  };
}

export type RoomsApi = ReturnType<typeof createRoomsApi>;
