"use client";

import dynamic from "next/dynamic";
import type { Role } from "@/contracts/board";
import { isSupabaseConfigured } from "@/lib/env";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { RoomGate } from "@/rooms/RoomGate";

// Konva needs `window`, so the board renders only in the browser.
const Board = dynamic(() => import("@/canvas/Board"), {
  ssr: false,
  loading: () => <p className="p-6 text-muted">Loading board…</p>,
});

export function BoardClient(props: { roomId: string; role: Role; debug: boolean }) {
  if (!isSupabaseConfigured()) return <Board {...props} />;
  const supabase = getSupabaseBrowserClient();
  return (
    <RoomGate supabase={supabase} roomId={props.roomId}>
      {({ role, token, user, roomName }) => (
        <Board roomId={props.roomId} debug={props.debug} role={role} session={{ supabase, token, user, roomName }} />
      )}
    </RoomGate>
  );
}
