"use client";

import type { SupabaseClient } from "@supabase/supabase-js";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { LoginProblem, LoginPrompt } from "./LoginPrompt";
import { createRoomsApi, parseRoomCode, type Room } from "./roomsApi";
import { card, field, messageOf, primary, secondary } from "./ui";
import { displayName, useSession } from "./useSession";

/** Signed-in home for boards: your boards, a new one, or join with a code (T2.2). */
export function Lobby({ supabase }: { supabase: SupabaseClient }) {
  const { session, error } = useSession(supabase);
  const router = useRouter();
  const api = useMemo(() => createRoomsApi(supabase), [supabase]);
  const [rooms, setRooms] = useState<Room[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [passcode, setPasscode] = useState("");
  const [guestsCanEdit, setGuestsCanEdit] = useState(true);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [joinError, setJoinError] = useState<string | null>(null);
  const userId = session?.user.id;

  useEffect(() => {
    if (!userId) return;
    let active = true;
    api
      .mine(userId)
      .then((r) => active && setRooms(r))
      .catch((err: unknown) => active && setListError(messageOf(err)));
    return () => {
      active = false;
    };
  }, [api, userId]);

  if (error) return <LoginProblem message={error} />;
  if (session === undefined) return <p className="text-muted">Loading…</p>;
  if (session === null) return <LoginPrompt back="/boards" />;

  const create = async () => {
    setCreating(true);
    setCreateError(null);
    try {
      router.push(`/board/${await api.create({ name, passcode, guestsCanEdit })}`);
    } catch (err) {
      setCreateError(messageOf(err));
      setCreating(false);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <p className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted">
        Signed in as {displayName(session)}
        <a href="/#/gallery" className="underline">
          Your account
        </a>
      </p>

      <section className={card} aria-labelledby="mine">
        <h2 id="mine" className="text-lg font-medium">
          Your boards
        </h2>
        {listError ? (
          <p role="alert" className="text-warn">
            {listError}
          </p>
        ) : rooms === null ? (
          <p className="text-muted">Loading…</p>
        ) : rooms.length === 0 ? (
          <p className="text-muted">No boards yet. Create one below.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-border">
            {rooms.map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-3 py-2">
                <Link href={`/board/${r.id}`} className="underline">
                  {r.name}
                </Link>
                <span className="text-sm text-muted">
                  {r.isOwner ? "Yours" : "Shared with you"}
                  {r.hasPasscode ? " · passcode" : ""}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <form
        className={card}
        onSubmit={(e) => {
          e.preventDefault();
          void create();
        }}
      >
        <h2 className="text-lg font-medium">New board</h2>
        <label className="flex flex-col gap-1 text-sm">
          Name
          <input className={field} value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Passcode (optional, at least 4 characters)
          <input className={field} value={passcode} onChange={(e) => setPasscode(e.target.value)} minLength={4} maxLength={64} autoComplete="off" />
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={guestsCanEdit} onChange={(e) => setGuestsCanEdit(e.target.checked)} />
          People who join can edit
        </label>
        {createError && (
          <p role="alert" className="text-sm text-warn">
            {createError}
          </p>
        )}
        <button type="submit" className={`${primary} self-start`} disabled={creating}>
          Create board
        </button>
      </form>

      <form
        className={card}
        onSubmit={(e) => {
          e.preventDefault();
          const id = parseRoomCode(code);
          if (id) router.push(`/board/${id}`);
          else setJoinError("That doesn't look like a board link or code.");
        }}
      >
        <h2 className="text-lg font-medium">Join a board</h2>
        <label className="flex flex-col gap-1 text-sm">
          Board link or code
          <input
            className={field}
            value={code}
            onChange={(e) => {
              setCode(e.target.value);
              setJoinError(null);
            }}
            required
          />
        </label>
        {joinError && (
          <p role="alert" className="text-sm text-warn">
            {joinError}
          </p>
        )}
        <button type="submit" className={`${secondary} self-start`}>
          Join
        </button>
      </form>
    </div>
  );
}
