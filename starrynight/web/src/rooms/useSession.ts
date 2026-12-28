"use client";

import type { Session, SupabaseClient } from "@supabase/supabase-js";
import { useEffect, useState } from "react";

/** The Supabase session: undefined while it is being read, null when signed out. */
export function useSession(supabase: SupabaseClient): Session | null | undefined {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  useEffect(() => {
    let active = true;
    void supabase.auth
      .getSession()
      .then(({ data }) => active && setSession(data.session))
      .catch(() => active && setSession(null));
    const { data } = supabase.auth.onAuthStateChange((_event, next) => active && setSession(next));
    return () => {
      active = false;
      data.subscription.unsubscribe();
    };
  }, [supabase]);
  return session;
}

export function displayName(session: Session): string {
  const given = (session.user.user_metadata as { display_name?: unknown } | undefined)?.display_name;
  return (typeof given === "string" && given.trim()) || session.user.email?.split("@")[0] || "Guest";
}
