import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeSupabase, ROOM, USER } from "@/test/supabase";
import { Lobby } from "./Lobby";
import { RoomGate, type Admission } from "./RoomGate";
import { linkStudioLogin } from "./studioLogin";
import { Members } from "./Members";
import { createRoomsApi, parseRoomCode, roomError } from "./roomsApi";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
afterEach(() => {
  cleanup();
  push.mockClear();
});

const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

beforeEach(() => {
  localStorage.setItem("ns.session", JSON.stringify({ email: "irein@neu.edu.tr", access: "old", refresh: "r" }));
  localStorage.setItem("ns.boards-for", "irein@neu.edu.tr");
});

describe("rooms API", () => {
  it("reads a board code or a pasted link, and nothing else", () => {
    expect(parseRoomCode(ROOM.toUpperCase())).toBe(ROOM);
    expect(parseRoomCode(` https://x.test/board/${ROOM}/?role=viewer `)).toBe(ROOM);
    expect(parseRoomCode("demo")).toBeNull();
    expect(parseRoomCode("")).toBeNull();
  });

  it.each([
    ["invalid_passcode", "passcode_needed"],
    ["invalid_passcode_length", "invalid"],
    ["too_many_attempts", "passcode_needed"],
    ["room_not_found", "not_found"],
    ["not_authenticated", "signed_out"],
    ["JWT expired", "signed_out"],
    ['violates check constraint "rooms_name_check"', "invalid"],
    ["boom", "failed"],
  ])("explains %s", (message, code) => expect(roomError({ message }).code).toBe(code));

  it("creates a room with the chosen passcode and guest role", async () => {
    const f = fakeSupabase();
    const api = createRoomsApi(f.supabase);
    await expect(api.create({ name: " Demo ", passcode: "1234", guestsCanEdit: false })).resolves.toBe(ROOM);
    expect(f.rpc).toHaveBeenCalledWith("create_room", { p_name: "Demo", p_passcode: "1234", p_default_role: "viewer" });
    await api.create({ name: "Open", passcode: "", guestsCanEdit: true });
    expect(f.rpc).toHaveBeenLastCalledWith("create_room", { p_name: "Open", p_passcode: null, p_default_role: "editor" });
  });
});

describe("RoomGate", () => {
  const open = (f: ReturnType<typeof fakeSupabase>) => {
    const seen: Admission[] = [];
    render(
      <RoomGate supabase={f.supabase} roomId={ROOM}>
        {(a) => {
          seen.push(a);
          return <p>board as {a.role}</p>;
        }}
      </RoomGate>,
    );
    return seen;
  };

  it("lets a member in with the role from the database", async () => {
    const seen = open(fakeSupabase({ role: "viewer" }));
    await screen.findByText("board as viewer");
    expect(seen.at(-1)).toEqual({ role: "viewer", token: "tok", user: { id: USER, name: "Irein" }, roomName: "Demo board" });
  });

  it("asks for the passcode, refuses a wrong one and accepts the right one", async () => {
    open(fakeSupabase({ passcode: "stars" }));
    await screen.findByText("This board has a passcode");
    expect(screen.queryByRole("alert")).toBeNull(); // nothing was typed yet, so nothing is wrong
    type("Passcode", "moon");
    click("Open board");
    expect((await screen.findByRole("alert")).textContent).toBe("That passcode is not right.");
    expect(screen.queryByText(/board as/)).toBeNull();
    type("Passcode", "stars");
    click("Open board");
    await screen.findByText("board as editor");
  });

  it("sends people who are not logged in to the studio's login, and back", async () => {
    localStorage.clear();
    const f = fakeSupabase({ signedIn: false });
    open(f);
    const link = await screen.findByRole("link", { name: "Log in" });
    expect(link.getAttribute("href")).toBe(`/#/login?next=${encodeURIComponent(`/board/${ROOM}`)}`);
    expect(f.rpc).not.toHaveBeenCalled();
  });

  it("says when the board does not exist", async () => {
    open(fakeSupabase({ roomExists: false }));
    expect((await screen.findByRole("alert")).textContent).toBe("There is no board with this code.");
  });

  it("closes the board when the person signs out", async () => {
    const f = fakeSupabase();
    open(f);
    await screen.findByText("board as editor");
    f.emit(null);
    await screen.findByText("Log in to use boards");
  });
});

describe("Lobby", () => {
  it("lists boards, creates one and joins by link", async () => {
    const f = fakeSupabase();
    render(<Lobby supabase={f.supabase} />);
    await screen.findByText("Demo board");
    expect(screen.getByText("Yours · passcode")).toBeTruthy();
    expect(screen.getByText("Shared with you")).toBeTruthy();

    type("Name", "Defense");
    click("Create board");
    await waitFor(() => expect(push).toHaveBeenCalledWith(`/board/${ROOM}`));

    type("Board link or code", "nonsense");
    click("Join");
    expect(screen.getByRole("alert").textContent).toContain("doesn't look like a board link");
    type("Board link or code", ROOM);
    click("Join");
    expect(push).toHaveBeenLastCalledWith(`/board/${ROOM}`);
  });
});

describe("one login for the studio and boards", () => {
  const answers = (...list: Array<[number, unknown]>) => {
    const f = vi.fn(async (path: string) => {
      if (!list.length) throw new Error(`unexpected call to ${path}`);
      const [status, body] = list.shift()!;
      return new Response(JSON.stringify(body), { status });
    });
    vi.stubGlobal("fetch", f);
    return f;
  };
  const TOKEN = { token_hash: "one-time", type: "magiclink" };
  beforeEach(() => localStorage.removeItem("ns.boards-for"));
  afterEach(() => vi.unstubAllGlobals());

  it("opens boards with the studio login, renewing it first when it is old", async () => {
    const f = fakeSupabase({ signedIn: false });
    const fetched = answers([401, {}], [200, { access: "fresh" }], [200, TOKEN]);
    const [a, b] = await Promise.all([linkStudioLogin(f.supabase), linkStudioLogin(f.supabase)]); // React asks twice
    expect(a?.user.id).toBe(USER);
    expect(b).toBe(a);
    expect(f.client.auth.verifyOtp).toHaveBeenCalledExactlyOnceWith(TOKEN);
    expect(fetched.mock.calls.map((c) => c[0])).toEqual(["/accounts/board-session/", "/accounts/login/refresh/", "/accounts/board-session/"]);
    expect(JSON.parse(localStorage.getItem("ns.session")!).access).toBe("fresh");
    await linkStudioLogin(f.supabase);
    expect(fetched).toHaveBeenCalledTimes(3); // still linked, so nothing to ask
  });

  it("never shows one person's boards to the next person on the same computer", async () => {
    const f = fakeSupabase();
    localStorage.setItem("ns.boards-for", "someone@else.com");
    answers([200, TOKEN]);
    await linkStudioLogin(f.supabase);
    expect(f.client.auth.signOut).toHaveBeenCalledWith({ scope: "local" });
    expect(f.client.auth.verifyOtp).toHaveBeenCalledOnce();
  });

  it("signs out of boards when the studio is logged out or its login ran out", async () => {
    const f = fakeSupabase({ signedIn: false });
    answers([401, {}], [401, {}]);
    await expect(linkStudioLogin(f.supabase)).resolves.toBeNull();
    expect(localStorage.getItem("ns.session")).toBeNull();
    const g = fakeSupabase();
    await expect(linkStudioLogin(g.supabase)).resolves.toBeNull();
    expect(g.client.auth.signOut).toHaveBeenCalled();
  });

  it("explains a problem and offers another try", async () => {
    answers([503, { error: { code: "boards_not_configured", message: "Shared boards aren't set up on this server yet." } }]);
    render(<Lobby supabase={fakeSupabase({ signedIn: false }).supabase} />);
    expect((await screen.findByRole("alert")).textContent).toContain("aren't set up");
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    answers([200, { ...TOKEN, token_hash: "used" }]);
    await expect(linkStudioLogin(fakeSupabase({ signedIn: false }).supabase)).rejects.toThrow("didn't work");
  });
});

describe("people on a board", () => {
  it("lets the owner change what someone may do", async () => {
    const f = fakeSupabase({ role: "owner" });
    render(<Members api={createRoomsApi(f.supabase)} roomId={ROOM} userId={USER} isOwner />);
    const festus = await screen.findByLabelText<HTMLSelectElement>("What Festus can do");
    expect(screen.getAllByRole("listitem").map((li) => li.firstChild!.textContent)).toEqual(["Irein (you)", "Festus", "Someone"]);
    fireEvent.change(festus, { target: { value: "viewer" } });
    await screen.findByText(/Festus can only view/);
    expect(f.rpc).toHaveBeenCalledWith("set_member_role", { p_room_id: ROOM, p_user_id: "festus", p_role: "viewer" });
    expect(festus.value).toBe("viewer");
  });

  it("shows roles without controls to everyone else, and explains a refusal", async () => {
    const f = fakeSupabase({ role: "editor" });
    const api = createRoomsApi(f.supabase);
    render(<Members api={api} roomId={ROOM} userId="festus" isOwner={false} />);
    await screen.findByText("Festus (you)");
    expect(screen.queryByRole("combobox")).toBeNull();
    await expect(api.setRole(ROOM, USER, "viewer")).rejects.toThrow("Only the owner");
  });
});
