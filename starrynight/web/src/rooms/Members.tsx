"use client";

/** Who is on a board and what they may do. Owners can change it; the database checks that again. */
import { useEffect, useState } from "react";
import type { Role } from "@/contracts/board";
import type { Member, RoomsApi } from "./roomsApi";
import { messageOf } from "./ui";

const ROLE_LABEL: Record<Role, string> = { owner: "Owner", editor: "Can edit", viewer: "Can view" };

export function Members({ api, roomId, userId, isOwner }: { api: RoomsApi; roomId: string; userId: string; isOwner: boolean }) {
  const [members, setMembers] = useState<Member[] | null>(null);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    api.members(roomId).then(
      (m) => active && setMembers(m),
      (err) => active && setNote(messageOf(err)),
    );
    return () => {
      active = false;
    };
  }, [api, roomId]);

  const change = async (m: Member, role: Role) => {
    setNote(null);
    try {
      await api.setRole(roomId, m.id, role);
      setMembers((all) => all?.map((x) => (x.id === m.id ? { ...x, role } : x)) ?? null);
      setNote(`${m.name} ${role === "viewer" ? "can only view" : "can edit"} from the next time they open the board.`);
    } catch (err) {
      setNote(messageOf(err));
    }
  };

  return (
    <div className="flex flex-col gap-1 px-3 pb-2 pt-3">
      <h2 className="font-semibold">People</h2>
      {!members && !note && <p className="text-chrome-muted">Loading…</p>}
      <ul className="flex max-h-60 flex-col overflow-y-auto">
        {members?.map((m) => (
          <li key={m.id} className="flex min-h-11 items-center justify-between gap-2">
            <span className="truncate">{m.id === userId ? `${m.name} (you)` : m.name}</span>
            {isOwner && m.role !== "owner" ? (
              <select
                aria-label={`What ${m.name} can do`}
                className="h-9 rounded-[7px] bg-chrome-2 px-2 focus-visible:outline-2 focus-visible:outline-[#a78bfa]"
                value={m.role}
                onChange={(e) => void change(m, e.target.value as Role)}
              >
                <option value="editor">{ROLE_LABEL.editor}</option>
                <option value="viewer">{ROLE_LABEL.viewer}</option>
              </select>
            ) : (
              <span className="text-chrome-muted">{ROLE_LABEL[m.role]}</span>
            )}
          </li>
        ))}
      </ul>
      {note && (
        <p role="status" className="text-chrome-muted">
          {note}
        </p>
      )}
    </div>
  );
}
