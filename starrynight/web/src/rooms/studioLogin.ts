/**
 * One sign-in: boards use the studio's login (ARCHITECTURE_SPEC D2). The studio keeps its session in this
 * browser; our server swaps it for a Supabase session, which the database rules and the sync server check.
 */
import type { Session, SupabaseClient } from "@supabase/supabase-js";

const STUDIO_KEY = "ns.session"; // written by src/studio/engine.ts
const LINKED_KEY = "ns.boards-for"; // whose Supabase session this browser holds

interface StudioSession {
  email: string;
  access: string;
  refresh: string;
}

function read(): StudioSession | null {
  try {
    const s = JSON.parse(localStorage.getItem(STUDIO_KEY) ?? "null") as StudioSession | null;
    return s?.email && s.refresh ? s : null;
  } catch {
    return null;
  }
}

const post = (path: string, init: RequestInit = {}) =>
  fetch(path, { method: "POST", ...init, headers: { Accept: "application/json", "Content-Type": "application/json", ...init.headers } });

async function boardToken(studio: StudioSession): Promise<Response> {
  const ask = (access: string) => post("/accounts/board-session/", { headers: { Authorization: `Bearer ${access}` } });
  const res = await ask(studio.access);
  if (res.status !== 401) return res;
  // access tokens last 5 minutes
  const renewed = await post("/accounts/login/refresh/", { body: JSON.stringify({ refresh: studio.refresh }) });
  if (!renewed.ok) return renewed;
  const t = (await renewed.json()) as { access: string; refresh?: string };
  localStorage.setItem(STUDIO_KEY, JSON.stringify({ ...studio, access: t.access, refresh: t.refresh ?? studio.refresh }));
  return ask(t.access);
}

async function link(supabase: SupabaseClient): Promise<Session | null> {
  const studio = read();
  const { data } = await supabase.auth.getSession();
  if (!studio) {
    if (data.session) await supabase.auth.signOut({ scope: "local" }); // logged out in the studio
    localStorage.removeItem(LINKED_KEY);
    return null;
  }
  if (data.session && localStorage.getItem(LINKED_KEY) === studio.email) return data.session;
  if (data.session) await supabase.auth.signOut({ scope: "local" }); // someone else was using this browser

  const res = await boardToken(studio);
  if (res.status === 401) {
    localStorage.removeItem(STUDIO_KEY); // expired
    return null;
  }
  const body = (await res.json().catch(() => null)) as { token_hash?: string; type?: string; error?: { message?: string } } | null;
  if (!res.ok || !body?.token_hash) throw new Error(body?.error?.message ?? "Boards aren't available right now. Try again in a moment.");
  const { data: opened, error } = await supabase.auth.verifyOtp({ token_hash: body.token_hash, type: body.type as "magiclink" });
  if (error || !opened.session) throw new Error("Signing in to boards didn't work. Try again.");
  localStorage.setItem(LINKED_KEY, studio.email);
  return opened.session;
}

/** Tokens work once, so callers at the same moment share one attempt. */
let running: Promise<Session | null> | null = null;
export function linkStudioLogin(supabase: SupabaseClient): Promise<Session | null> {
  running ??= link(supabase).finally(() => {
    running = null;
  });
  return running;
}

export const loginUrl = (back: string) => `/#/login?next=${encodeURIComponent(back)}`;
