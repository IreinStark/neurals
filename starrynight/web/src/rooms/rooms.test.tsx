import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeSupabase, ROOM, USER } from "@/test/supabase";
import { Lobby } from "./Lobby";
import { RoomGate, type Admission } from "./RoomGate";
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

  it("asks signed-out people to sign in first", async () => {
    const f = fakeSupabase({ signedIn: false });
    open(f);
    await screen.findByText("Sign in to your boards");
    expect(f.rpc).not.toHaveBeenCalled();
    type("Email", "irein@neu.edu.tr");
    type("Password", "nope");
    click("Sign in");
    expect((await screen.findByRole("alert")).textContent).toBe("Invalid login credentials");
    type("Password", "right-password");
    click("Sign in");
    await screen.findByText("board as editor");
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
    await screen.findByText("Sign in to your boards");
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

    click("Sign out");
    await screen.findByText("Sign in to your boards");
  });

  it("creates an account and points to the confirmation email", async () => {
    const f = fakeSupabase({ signedIn: false });
    render(<Lobby supabase={f.supabase} />);
    fireEvent.click(await screen.findByRole("button", { name: "Create an account" }));
    type("Your name", "Festus");
    type("Email", "f@neu.edu.tr");
    type("Password", "long-enough");
    click("Create account");
    expect((await screen.findByRole("status")).textContent).toContain("Check your email");
    expect(f.client.auth.signUp).toHaveBeenCalledWith(expect.objectContaining({ email: "f@neu.edu.tr", options: expect.objectContaining({ data: { display_name: "Festus" } }) }));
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
