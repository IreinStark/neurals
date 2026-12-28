/** The whole board in jsdom: real Konva, real Yjs and presence, only the network is replaced. */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import Konva from "konva";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { addNode, listNodes } from "@/collab/schema";
import type { BoardNode, Role } from "@/contracts/board";
import { FakeWorker, installBrowser } from "@/test/browser";
import { fakeSupabase, ROOM, USER } from "@/test/supabase";

interface FakeProvider {
  doc: Y.Doc;
  awareness: Awareness;
  url: string;
  params: Record<string, string>;
  fire: (event: string, arg: unknown) => void;
  destroyed: boolean;
}
const providers = vi.hoisted(() => [] as unknown[]) as FakeProvider[];
vi.mock("y-partykit/provider", async () => {
  const { Awareness: A } = await import("y-protocols/awareness");
  return {
    default: class {
      awareness: Awareness;
      url = "ws://sync.test/room?token=old";
      params: Record<string, string>;
      wsUnsuccessfulReconnects = 3;
      destroyed = false;
      private readonly handlers: Record<string, (arg: unknown) => void> = {};
      constructor(_h: string, _r: string, readonly doc: Y.Doc, opts: { params: Record<string, string> }) {
        this.awareness = new A(doc);
        this.params = opts.params;
        providers.push(this as unknown as FakeProvider);
      }
      on(event: string, fn: (arg: unknown) => void) {
        this.handlers[event] = fn;
      }
      fire(event: string, arg: unknown) {
        this.handlers[event]?.(arg);
      }
      destroy() {
        this.destroyed = true;
        this.awareness.destroy();
      }
    },
  };
});

import Board, { type BoardProps } from "./Board";
import { STICKY_COLORS, useCanvasStore } from "./store";
import { IDENTITY } from "./viewport";

beforeAll(() => {
  installBrowser();
  vi.stubGlobal("Worker", FakeWorker);
  // the stub canvas has no pixels to hit-test, so find shapes by their boxes
  Konva.Stage.prototype.getIntersection = function (this: Konva.Stage, pos: { x: number; y: number }) {
    const shapes = this.find<Konva.Shape>("Shape").filter((s) => {
      if (!s.isListening() || !s.isVisible() || s.getParent()?.className === "Transformer") return false;
      const r = s.getClientRect();
      return pos.x >= r.x && pos.x <= r.x + r.width && pos.y >= r.y && pos.y <= r.y + r.height;
    });
    return shapes.at(-1) ?? null;
  } as unknown as typeof Konva.Stage.prototype.getIntersection;
});
beforeEach(() => {
  providers.length = 0;
  useCanvasStore.setState({ tool: "select", viewport: IDENTITY, selection: [], editingStickyId: null, stickyColor: STICKY_COLORS[0] });
});
afterEach(cleanup);

const frame = () => act(async () => void (await new Promise((r) => setTimeout(r, 40))));
const doc = () => providers.at(-1)!.doc;
const nodes = () => listNodes(doc());
const key = (k: string, extra: KeyboardEventInit = {}) => fireEvent.keyDown(window, { key: k, code: k === " " ? "Space" : k, ...extra });
const stage = () => Konva.stages.at(-1)!;

async function open(role: Role = "editor", props: Partial<BoardProps> = {}) {
  const view = render(<Board roomId="demo" role={role} debug {...props} />);
  await frame();
  await act(async () => {
    providers.at(-1)!.fire("status", { status: "connected" });
    providers.at(-1)!.fire("sync", true);
  });
  await frame();
  return view;
}

/** World coordinates: the board puts (0,0) in the middle of the 1280×800 screen. */
const at = (x: number, y: number) => ({ clientX: x + 640, clientY: y + 400 });
function pointer(type: "down" | "move" | "up", x: number, y: number, extra: object = {}) {
  const init = { bubbles: true, cancelable: true, button: 0, ...at(x, y), ...extra };
  const target = stage().content;
  act(() => {
    target.dispatchEvent(Object.assign(new MouseEvent(`pointer${type}`, init), { pointerId: 1, pointerType: "mouse" }));
    target.dispatchEvent(new MouseEvent(`mouse${type}`, init));
  });
}
async function drag(from: [number, number], to: [number, number], extra: object = {}) {
  pointer("down", ...from, extra);
  for (let i = 1; i <= 4; i++) pointer("move", from[0] + ((to[0] - from[0]) * i) / 4, from[1] + ((to[1] - from[1]) * i) / 4, extra);
  pointer("up", ...to, extra);
  await frame();
}
const rect = (id: string, x = 0, y = 0) =>
  act(async () => {
    addNode(doc(), { id, type: "rect", x, y, width: 100, height: 80, rotation: 0, scaleX: 1, scaleY: 1, fill: "#fff", stroke: "#000", strokeWidth: 2, createdBy: "me" });
    await new Promise((r) => setTimeout(r, 40));
  });
/** Someone else on the board, with this selection. */
async function peer(selection: string[], extra: object = {}, clientId = 1) {
  await act(async () => {
    const aw = providers.at(-1)!.awareness;
    aw.states.set(clientId, { user: { id: "p", name: "Festus", color: "#e5484d", role: "editor" }, selection, cursor: null, drawing: null, ...extra });
    aw.emit("change", [{ added: [], updated: [clientId], removed: [] }, "test"]);
    await new Promise((r) => setTimeout(r, 40));
  });
}

describe("drawing", () => {
  it("draws each shape with its tool", async () => {
    await open();
    key("r");
    await drag([-200, -100], [-100, 0]);
    key("o");
    await drag([0, 0], [100, 60]);
    key("a");
    await drag([200, 0], [300, 50]);
    key("p");
    await drag([-300, 100], [-200, 160]);
    pointer("down", 0, 300); // a dot
    pointer("up", 0, 300);
    await frame();
    expect(nodes().map((n) => n.type)).toEqual(["rect", "ellipse", "arrow", "stroke", "stroke"]); // the pen stays on
    expect(nodes()[0]).toMatchObject({ x: -200, y: -100, width: 100, height: 100 });
    expect(nodes()[1]).toMatchObject({ x: 50, y: 30 }); // ellipses are placed by their centre
    expect(nodes()[2]).toMatchObject({ points: [0, 0, 100, 50] });
  });

  it("ignores a click with a shape tool", async () => {
    await open();
    key("r");
    pointer("down", 0, 0);
    pointer("up", 0, 0);
    expect(nodes()).toEqual([]);
  });

  it("adds a sticky note and types into it", async () => {
    await open();
    key("n");
    pointer("down", 0, 0);
    pointer("up", 0, 0);
    await frame();
    const text = screen.getByLabelText("Sticky note text");
    fireEvent.change(text, { target: { value: "Hello" } });
    fireEvent.keyDown(text, { key: "Escape" });
    await frame();
    expect(nodes()[0]).toMatchObject({ type: "sticky", text: "Hello", x: -100, y: -100 });
    expect(screen.queryByLabelText("Sticky note text")).toBeNull();
    await act(async () => void stage().findOne(`#${nodes()[0]!.id}`)!.fire("dblclick", {}, true));
    expect(screen.getByLabelText<HTMLTextAreaElement>("Sticky note text").value).toBe("Hello");
  });
});

describe("selecting and moving", () => {
  it("drags a shape and saves where it was dropped", async () => {
    await open();
    await rect("a");
    await drag([50, 40], [150, 90]);
    expect(nodes()[0]).toMatchObject({ x: 100, y: 50 });
    expect(useCanvasStore.getState().selection).toEqual(["a"]);
  });

  it("a re-render with the older position during a drag does not change the drop", async () => {
    await open();
    await rect("a");
    const shape = stage().findOne("#a")!;
    pointer("down", 50, 40);
    pointer("move", 90, 40);
    await frame();
    pointer("move", 150, 40);
    shape.x(40); // what react-konva did when it re-rendered with the older synced position
    pointer("up", 150, 40);
    await frame();
    expect(nodes()[0]!.x).toBe(100);
  });

  it("shift-click and marquee select several; delete, undo and redo work", async () => {
    await open();
    await rect("a", 0, 0);
    await rect("b", 200, 0);
    pointer("down", 50, 40);
    pointer("up", 50, 40);
    pointer("down", 250, 40, { shiftKey: true });
    pointer("up", 250, 40, { shiftKey: true });
    expect(useCanvasStore.getState().selection).toEqual(["a", "b"]);
    pointer("down", 250, 40, { shiftKey: true });
    pointer("up", 250, 40, { shiftKey: true });
    expect(useCanvasStore.getState().selection).toEqual(["a"]);

    key("Escape");
    await drag([-50, -50], [400, 200]);
    expect([...useCanvasStore.getState().selection].sort()).toEqual(["a", "b"]);
    await act(async () => void (await new Promise((r) => setTimeout(r, 450)))); // undo groups quick actions
    key("Delete");
    expect(nodes()).toEqual([]);
    key("z", { metaKey: true });
    expect(nodes().length).toBeGreaterThan(0);
    key("z", { metaKey: true, shiftKey: true });
    expect(nodes()).toEqual([]);
    key("z", { ctrlKey: true });
    key("y", { ctrlKey: true });
    expect(nodes()).toEqual([]);
  });

  it("select all skips what others hold", async () => {
    await open();
    await rect("a");
    await rect("b", 200);
    await peer(["a"]);
    key("a", { metaKey: true });
    expect(useCanvasStore.getState().selection).toEqual(["b"]);
    await drag([50, 40], [150, 40]); // locked: stays
    expect(nodes()[0]).toMatchObject({ x: 0 });
  });

  it("resizing changes the size of boxes and the scale of strokes", async () => {
    await open();
    await rect("a");
    await act(async () => {
      addNode(doc(), { id: "s", type: "stroke", x: 0, y: 200, points: [0, 0, 50, 50], color: "#000", width: 4, opacity: 1, rotation: 0, scaleX: 1, scaleY: 1, createdBy: "me" });
      await new Promise((r) => setTimeout(r, 40));
    });
    key("a", { metaKey: true });
    await frame();
    const tr = stage().findOne("Transformer") as Konva.Transformer;
    expect(tr.nodes()).toHaveLength(2);
    tr.nodes().forEach((n) => n.scale({ x: 2, y: 2 }));
    act(() => void tr.fire("transformend"));
    expect(nodes()[0]).toMatchObject({ width: 200, height: 160, scaleX: 1 });
    expect(nodes()[1]).toMatchObject({ scaleX: 2, scaleY: 2 });
  });
});

describe("moving around", () => {
  it("pans with space, middle button and wheel, and zooms", async () => {
    await open();
    const v = () => useCanvasStore.getState().viewport;
    key(" ");
    await drag([0, 0], [30, 20]);
    fireEvent.keyUp(window, { code: "Space" });
    expect(v()).toMatchObject({ x: 670, y: 420 });
    await drag([0, 0], [10, 0], { button: 1 });
    expect(v().x).toBe(680);
    act(() => void stage().content.dispatchEvent(new WheelEvent("wheel", { deltaX: 10, deltaY: 5, ...at(0, 0), cancelable: true })));
    expect(v()).toMatchObject({ x: 670, y: 415 });
    act(() => void stage().content.dispatchEvent(new WheelEvent("wheel", { deltaY: -20, ctrlKey: true, ...at(0, 0), cancelable: true })));
    expect(v().scale).toBeGreaterThan(1);
    fireEvent.click(screen.getByRole("button", { name: /^Fit/ }));
    expect(v().scale).toBe(1);
    key("=", { metaKey: true });
    key("-", { metaKey: true });
    expect(v().scale).toBeCloseTo(1);
    await rect("a");
    key("0", { metaKey: true });
    expect(v().scale).toBeGreaterThan(1);
    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    fireEvent.click(screen.getByRole("button", { name: "Zoom out" }));
  });
});

describe("other people", () => {
  it("shows them, their cursor and their stroke in progress", async () => {
    await open();
    await rect("a");
    await peer(["a"], { cursor: { x: 5, y: 5 }, drawing: { points: [0, 0, 9, 9], color: "#000", width: 2 } });
    expect(screen.getByTestId("peer-count").textContent).toBe("2 here");
    expect(stage().find("Text").filter((t) => (t as Konva.Text).text() === "Festus")).toHaveLength(2); // lock label and cursor
  });

  it("viewers can't draw or edit", async () => {
    await open("viewer");
    expect(screen.getByText("View only")).toBeTruthy();
    key("r");
    await drag([0, 0], [100, 100]);
    expect(nodes()).toEqual([]);
    expect(providers.at(-1)!.awareness.getLocalState()).toMatchObject({ selection: [] });
  });

  it("reports a lost connection", async () => {
    await open();
    await act(async () => providers.at(-1)!.fire("status", { status: "disconnected" }));
    expect(screen.getByTestId("connection-status").textContent).toContain("Can't reach sync server");
  });
});

describe("toolbar", () => {
  it("changes colour, width and tools, and copies links", async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>(async () => undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    await open();
    expect(screen.queryByLabelText("Colour #e5484d")).toBeNull(); // options appear with the tool that uses them
    fireEvent.click(screen.getByRole("button", { name: "Sticky note" }));
    fireEvent.click(screen.getByLabelText(`Sticky colour ${STICKY_COLORS[1]}`));
    fireEvent.click(screen.getByRole("button", { name: "Pen" }));
    fireEvent.click(screen.getByLabelText("Colour #e5484d"));
    fireEvent.click(screen.getByLabelText("Stroke width 8"));
    expect(useCanvasStore.getState()).toMatchObject({ color: "#e5484d", strokeWidth: 8, stickyColor: STICKY_COLORS[1], tool: "pen" });
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Copy view link" })));
    expect(writeText.mock.calls[0]![0]).toContain("?role=viewer");
    writeText.mockRejectedValueOnce(new Error("blocked"));
    const prompt = vi.spyOn(window, "prompt").mockReturnValue(null);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Copy edit link" })));
    expect(prompt).toHaveBeenCalledOnce();
    fireEvent.keyDown(screen.getByRole("group", { name: "Share" }), { key: "Escape" });
    expect(screen.queryByRole("group", { name: "Share" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByText("Draw something first.")).toBeTruthy();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("group", { name: "Save" })).toBeNull();
  });

  it("saves the board", async () => {
    URL.createObjectURL = () => "blob:x";
    URL.revokeObjectURL = () => undefined;
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    await open();
    await rect("a");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "SVG" })));
    await waitFor(() => expect(click).toHaveBeenCalledOnce());
    vi.stubGlobal("MediaRecorder", undefined);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "MP4" })));
    expect(screen.getByTestId("board-notice").textContent).toContain("can't record video");
  });
});

describe("pictures", () => {
  const file = () => new File(["x"], "a.png", { type: "image/png" });
  beforeEach(() => void vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width: 400, height: 200, close: () => undefined }))));

  it("adds one by button, drop and paste", async () => {
    await open();
    await act(async () => fireEvent.change(screen.getByLabelText("Picture file"), { target: { files: [file()] } }));
    await waitFor(() => expect(nodes()).toHaveLength(1));
    expect(nodes()[0]).toMatchObject({ type: "image", width: 400, height: 200, x: -200, y: -100 });
    const dropped = new MouseEvent("drop", { bubbles: true, cancelable: true, ...at(100, 100) });
    Object.defineProperty(dropped, "dataTransfer", { value: { files: [file()] } });
    await act(async () => void fireEvent(screen.getByTestId("board-canvas"), dropped));
    await waitFor(() => expect(nodes()).toHaveLength(2));
    expect(nodes()[1]).toMatchObject({ x: -100, y: 0 }); // centred where it was dropped
    await act(async () => fireEvent.paste(window, { clipboardData: { files: [file()] } }));
    await waitFor(() => expect(nodes()).toHaveLength(3));
    await waitFor(() => expect(stage().find("Image")).toHaveLength(3));
  });

  it("says why a file was refused, and never loads outside pictures", async () => {
    await open();
    await act(async () => fireEvent.change(screen.getByLabelText("Picture file"), { target: { files: [new File(["x"], "a.txt", { type: "text/plain" })] } }));
    expect(screen.getByTestId("board-notice").textContent).toContain("PNG, JPG or WebP");
    await act(async () => {
      addNode(doc(), { type: "image", src: "https://evil.test/track.png", assetId: "x", x: 0, y: 0, width: 50, height: 50, rotation: 0, scaleX: 1, scaleY: 1, createdBy: "x" });
      await new Promise((r) => setTimeout(r, 60));
    });
    expect(stage().find("Image")).toHaveLength(0);
    expect(stage().find("Text").some((t) => (t as Konva.Text).text() === "Picture unavailable")).toBe(true);
  });
});

describe("styling an area", () => {
  const style = async (name: string) => {
    await act(async () => fireEvent.click(screen.getByRole("button", { name })));
    await frame();
  };

  it("previews privately, then adds the result for everyone", async () => {
    await open();
    await rect("a");
    key("s");
    await drag([-20, -20], [140, 120]);
    await style("Mosaic");
    expect(screen.getByTestId("style-status").textContent).toContain("12 ms on WASM");
    expect(nodes()).toHaveLength(1);
    fireEvent.change(screen.getByLabelText("Compare before and after"), { target: { value: "30" } });
    fireEvent.change(screen.getByLabelText(/Strength/), { target: { value: "60" } });
    expect(screen.getByText("Strength: 60%")).toBeTruthy();
    await style("Add to board");
    expect(nodes()[1]).toMatchObject({ type: "image", styleId: "mosaic", sourceNodeIds: ["a"], x: -20, width: 160 });
    expect(screen.queryByTestId("style-region")).toBeNull();
  });

  it("works from the selection, and Cancel, Escape and tiny areas add nothing", async () => {
    await open();
    await rect("a");
    act(() => useCanvasStore.getState().setSelection(["a"]));
    await style("Style");
    expect(screen.getByTestId("style-region").style.width).toBe("124px"); // 100 plus 12 on each side
    await style("Cancel");
    expect(screen.queryByTestId("style-region")).toBeNull();
    key("s");
    await drag([0, 0], [10, 10]);
    expect(screen.queryByTestId("style-region")).toBeNull();
    key("s");
    await drag([0, 0], [100, 100]);
    key("Escape");
    expect(screen.queryByTestId("style-region")).toBeNull();
    expect(nodes()).toHaveLength(1);
  });

  it("explains a model that can't run", async () => {
    await open();
    await rect("a");
    key("s");
    await drag([0, 0], [100, 100]);
    FakeWorker.failWith = { code: "ep_unavailable", message: "No execution provider could load udnie" };
    await style("Udnie");
    FakeWorker.failWith = null;
    expect(screen.getByTestId("style-status").textContent).toContain("No execution provider");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Add to board" }).disabled).toBe(true);
  });
});

describe("signed-in rooms", () => {
  it("uses the account, records style timings, and keeps the connection when the token is renewed", async () => {
    const f = fakeSupabase();
    const session = { supabase: f.supabase, token: "old", user: { id: USER, name: "Irein" }, roomName: "Demo board" };
    const view = await open("editor", { roomId: ROOM, session });
    expect(screen.getByText("Demo board")).toBeTruthy();
    expect(providers[0]!.params).toMatchObject({ token: "old", uid: USER });
    expect(providers[0]!.awareness.getLocalState()).toMatchObject({ user: { name: "Irein" } });

    view.rerender(<Board roomId={ROOM} role="editor" debug session={{ ...session, token: "new" }} />);
    expect(providers).toHaveLength(1);
    expect(providers[0]!.url).toContain("token=new");

    await rect("a");
    key("s");
    await drag([0, 0], [100, 100]);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Great Wave" })));
    await frame();
    expect(f.inserts).toEqual([{ table: "style_telemetry", row: expect.objectContaining({ style_id: "wave", backend: "wasm", user_id: USER, room_id: ROOM }) }]);
    view.unmount();
    expect(providers[0]!.destroyed).toBe(true);
  });
});

it("exposes the debug hook", async () => {
  await open();
  const hook = (window as unknown as { __board: { nodes: () => BoardNode[]; peers: () => unknown[]; locks: () => string[]; viewport: () => object; awareness: () => unknown[] } }).__board;
  expect([hook.nodes(), hook.peers(), hook.locks()]).toEqual([[], [], []]);
  expect(hook.viewport()).toMatchObject({ scale: 1 });
  expect(Array.isArray(hook.awareness())).toBe(true);
});
