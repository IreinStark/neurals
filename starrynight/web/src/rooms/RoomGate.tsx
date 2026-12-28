"use client";

/**
 * Decides whether someone may open a board: sign in → join (with a passcode if there is one) →
 * board. The role comes from the database. The sync server checks it again on every connection,
 * so skipping this screen gains nothing.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { Role } from "@/contracts/board";
import { LoginProblem, LoginPrompt } from "./LoginPrompt";
import { createRoomsApi, RoomError } from "./roomsApi";
import { card, field, messageOf, primary } from "./ui";
import { displayName, useSession } from "./useSession";

export interface Admission {
  role: Role;
  token: string;
  user: { id: string; name: string };
  roomName?: string;
}

type State =
  | { kind: "joining" }
  | { kind: "passcode"; error: string | null; busy: boolean }
  | { kind: "refused"; message: string }
  | { kind: "in"; role: Role; roomName?: string };

export function RoomGate({ supabase, roomId, children }: { supabase: SupabaseClient; roomId: string; children: (a: Admission) => React.ReactNode }) {
  const { session, error } = useSession(supabase);
  const api = useMemo(() => createRoomsApi(supabase), [supabase]);
  const [state, setState] = useState<State>({ kind: "joining" });
  const [passcode, setPasscode] = useState("");
  const userId = session?.user.id;

  const join = useCallback(
    async (code?: string): Promise<State> => {
      try {
        const role = await api.join(roomId, code);
        return { kind: "in", role, roomName: (await api.name(roomId)) ?? undefined };
      } catch (err) {
        if (err instanceof RoomError && err.code === "passcode_needed")
          return { kind: "passcode", error: code ? err.message : null, busy: false };
        return { kind: "refused", message: messageOf(err) };
      }
    },
    [api, roomId],
  );

  useEffect(() => {
    if (!userId) return;
    let active = true;
    setState({ kind: "joining" });
    void join().then((next) => active && setState(next));
    return () => {
      active = false;
    };
  }, [join, userId]);

  if (session && state.kind === "in") {
    return children({
      role: state.role,
      roomName: state.roomName,
      token: session.access_token,
      user: { id: session.user.id, name: displayName(session) },
    });
  }

  return (
    <div className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-4 px-4">
      {error ? (
        <LoginProblem message={error} />
      ) : session === null ? (
        <LoginPrompt back={`/board/${roomId}`} />
      ) : session === undefined || state.kind === "joining" || state.kind === "in" ? (
        <p className="text-muted">Opening the board…</p>
      ) : state.kind === "passcode" ? (
        <form
          className={card}
          onSubmit={(e) => {
            e.preventDefault();
            setState({ kind: "passcode", error: null, busy: true });
            void join(passcode).then(setState);
          }}
        >
          <h2 className="text-lg font-medium">This board has a passcode</h2>
          <label className="flex flex-col gap-1 text-sm">
            Passcode
            <input className={field} type="password" value={passcode} onChange={(e) => setPasscode(e.target.value)} required autoComplete="off" />
          </label>
          {state.error && (
            <p role="alert" className="text-sm text-warn">
              {state.error}
            </p>
          )}
          <button type="submit" className={`${primary} self-start`} disabled={state.busy}>
            Open board
          </button>
        </form>
      ) : (
        <div className={card}>
          <p role="alert">{state.message}</p>
          <Link href="/boards" className="underline">
            Go to your boards
          </Link>
        </div>
      )}
    </div>
  );
}
