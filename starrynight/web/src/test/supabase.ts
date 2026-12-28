/** An in-memory Supabase with the behaviour of our SQL functions (tests only; the SQL has its own tests). */
import type { SupabaseClient } from "@supabase/supabase-js";
import { vi } from "vitest";

export const ROOM = "11111111-1111-4111-8111-111111111111";
export const USER = "22222222-2222-4222-8222-222222222222";

export function fakeSupabase(opts: { signedIn?: boolean; passcode?: string; role?: string; roomExists?: boolean } = {}) {
  const session = { access_token: "tok", user: { id: USER, email: "irein@neu.edu.tr", user_metadata: { display_name: "Irein" } } };
  let current: typeof session | null = opts.signedIn === false ? null : session;
  const listeners: Array<(e: string, s: typeof session | null) => void> = [];
  const emit = (s: typeof session | null) => {
    current = s;
    listeners.forEach((l) => l(s ? "SIGNED_IN" : "SIGNED_OUT", s));
  };
  const inserts: Array<{ table: string; row: unknown }> = [];
  const rooms = [
    { id: ROOM, name: "Demo board", owner_id: USER, has_passcode: true },
    { id: "33333333-3333-4333-8333-333333333333", name: "Festus's board", owner_id: "other", has_passcode: false },
  ];
  const members = [
    { user_id: "festus", role: "editor" },
    { user_id: USER, role: "owner" },
    { user_id: "gone", role: "viewer" },
  ];
  const people = [
    { id: USER, display_name: "Irein" },
    { id: "festus", display_name: "Festus" },
  ];
  const rpc = vi.fn(async (fn: string, args: Record<string, unknown>) => {
    if (fn === "create_room") return { data: ROOM, error: null };
    if (fn === "set_member_role") return { data: null, error: opts.role === "owner" ? null : { message: "forbidden" } };
    if (opts.roomExists === false) return { data: null, error: { message: "room_not_found" } };
    if (opts.passcode && args.p_passcode !== opts.passcode)
      return { data: null, error: args.p_passcode ? null : { message: "invalid_passcode" } };
    return { data: opts.role ?? "editor", error: null };
  });
  const storage = {
    upload: vi.fn(async (): Promise<{ error: { message: string } | null }> => ({ error: null })),
    remove: vi.fn(async () => ({ error: null })),
    createSignedUrl: vi.fn(async (path: string): Promise<{ data: { signedUrl: string } | null; error: { message: string } | null }> => ({
      data: { signedUrl: `https://files.test/${path}?sig=1` },
      error: null,
    })),
  };
  const insertResult: { error: { message: string } | null } = { error: null };
  const client = {
    auth: {
      getSession: async () => ({ data: { session: current } }),
      onAuthStateChange: (l: (typeof listeners)[number]) => {
        listeners.push(l);
        return { data: { subscription: { unsubscribe: () => void listeners.splice(listeners.indexOf(l), 1) } } };
      },
      signInWithPassword: vi.fn(async ({ password }: { password: string }) => {
        if (password !== "right-password") return { error: { message: "Invalid login credentials" } };
        emit(session);
        return { error: null };
      }),
      signUp: vi.fn(async () => ({ data: { session: null }, error: null })),
      signOut: vi.fn(async () => emit(null)),
    },
    rpc,
    storage: { from: () => storage },
    from: (table: string) => ({
      select: () => ({
        eq: (_c: string, id: string) => ({
          maybeSingle: async () => ({ data: rooms.find((r) => r.id === id) ?? null }),
          order: async () => ({ data: members, error: null }),
        }),
        in: async () => ({ data: people, error: null }),
        order: () => ({ limit: async () => ({ data: rooms, error: null }) }),
      }),
      insert: async (row: unknown) => {
        inserts.push({ table, row });
        return insertResult;
      },
    }),
  };
  return { supabase: client as unknown as SupabaseClient, client, rpc, storage, inserts, insertResult, emit };
}
