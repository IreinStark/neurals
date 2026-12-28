import { describe, expect, it } from "vitest";
import { DragTracker } from "./dragTracker";

describe("DragTracker", () => {
  it("draws a dragged node at its dragged position, not the older synced one", () => {
    const t = new DragTracker();
    t.record("a", { x: 100, y: 50 });
    expect(t.apply({ id: "a", x: 80, y: 40 })).toEqual({ id: "a", x: 100, y: 50 });
  });

  it("returns the same object when nothing changes, so memoised views don't re-render", () => {
    const t = new DragTracker();
    const idle = { id: "b", x: 1, y: 2 };
    expect(t.apply(idle)).toBe(idle);
    t.record("b", { x: 1, y: 2 });
    expect(t.apply(idle)).toBe(idle);
  });

  it("gives the last recorded position on finish and then forgets the node", () => {
    const t = new DragTracker();
    t.record("a", { x: 1, y: 1 });
    t.record("a", { x: 9, y: 9 });
    t.record("b", { x: 5, y: 5 });
    expect(t.finish("a")).toEqual({ x: 9, y: 9 });
    expect(t.finish("a")).toBeUndefined();
    expect(t.get("a")).toBeUndefined();
    expect(t.entries()).toEqual([["b", { x: 5, y: 5 }]]);
    expect(t.active).toBe(true);
    t.finish("b");
    expect(t.active).toBe(false);
  });

  it("forgets nodes deleted by someone else during the drag", () => {
    const t = new DragTracker();
    t.record("gone", { x: 1, y: 1 });
    t.record("kept", { x: 2, y: 2 });
    t.prune((id) => id === "kept");
    expect(t.entries().map(([id]) => id)).toEqual(["kept"]);
  });
});
