import type { Metadata } from "next";
import { notFound } from "next/navigation";
import type { Role } from "@/contracts/board";
import { BoardClient } from "./BoardClient";

export const metadata: Metadata = {
  title: "Board",
  robots: { index: false }, // a board link is an invitation, not a public page
};

const ROOM_RE = /^[a-z0-9][a-z0-9-]{0,63}$/i;

export default async function BoardPage({
  params,
  searchParams,
}: {
  params: Promise<{ roomId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { roomId } = await params;
  const query = await searchParams;
  if (!ROOM_RE.test(roomId)) notFound();

  // Open mode (no Supabase): the role comes from the link (?role=viewer) and the sync server enforces it.
  // With accounts on, BoardClient ignores this and takes the role from room_members.
  const role: Role = query.role === "viewer" ? "viewer" : query.role === "owner" ? "owner" : "editor";
  const debug = query.debug === "1";

  return (
    <main>
      <h1 className="sr-only">Whiteboard {roomId}</h1>
      <BoardClient roomId={roomId.toLowerCase()} role={role} debug={debug} />
    </main>
  );
}
