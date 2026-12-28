"use client";

import type { Session, SupabaseClient } from "@supabase/supabase-js";
import { useEffect, useState } from "react";
import { linkStudioLogin } from "./studioLogin";
import { messageOf } from "./ui";

/** `session` is undefined while it is being read, and null when nobody is logged in to the studio. */
export function useSession(supabase: SupabaseClient): { session: Session | null | undefined; error: string | null } {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    let ready = false;
    linkStudioLogin(supabase).then(
      (s) => {
        ready = true;
        if (active) setSession(s);
      },
      (err: unknown) => active && setError(messageOf(err)),
    );
    // Later changes only: a renewed token, or signing out. While linking, an old session may still be reported.
    const { data } = supabase.auth.onAuthStateChange((_event, next) => active && ready && setSession(next));
    return () => {
      active = false;
      data.subscription.unsubscribe();
    };
  }, [supabase]);
  return { session, error };
}

export function displayName(session: Session): string {
  const given = (session.user.user_metadata as { display_name?: unknown } | undefined)?.display_name;
  return (typeof given === "string" && given.trim()) || "Guest";
}
