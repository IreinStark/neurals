"use client";

import { NewBoardButton } from "@/components/NewBoardButton";
import { isSupabaseConfigured } from "@/lib/env";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { Lobby } from "@/rooms/Lobby";

export function BoardsClient() {
  if (isSupabaseConfigured()) return <Lobby supabase={getSupabaseBrowserClient()} />;
  return (
    <div className="flex flex-col gap-4">
      <NewBoardButton />
      <p className="text-sm text-muted">Accounts are off on this server, so anyone with a board&apos;s link can open it.</p>
    </div>
  );
}
