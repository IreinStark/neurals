/**
 * Where dragged nodes really are, while a drag is in progress.
 *
 * Konva moves a dragged shape immediately, but the shared doc (and so React's props) follow a
 * few milliseconds later. When React re-renders in between, react-konva writes the older synced
 * position back onto the shape. Reading the shape at that moment, on drop or from the throttled
 * live update, saved the older position and the shape landed short of the pointer.
 *
 * So positions are recorded from the drag events themselves and everything reads them from here.
 */
import type { Point } from "./viewport";

export class DragTracker {
  private readonly positions = new Map<string, Point>();

  get active(): boolean {
    return this.positions.size > 0;
  }

  record(id: string, p: Point): void {
    this.positions.set(id, { x: p.x, y: p.y });
  }

  get(id: string): Point | undefined {
    return this.positions.get(id);
  }

  /** Current positions of every node being dragged. */
  entries(): Array<[string, Point]> {
    return [...this.positions];
  }

  /** End one node's drag and return its final position. */
  finish(id: string): Point | undefined {
    const p = this.positions.get(id);
    this.positions.delete(id);
    return p;
  }

  /** Forget nodes that no longer exist (deleted by someone else mid-drag: no drop event follows). */
  prune(exists: (id: string) => boolean): void {
    for (const id of [...this.positions.keys()]) if (!exists(id)) this.positions.delete(id);
  }

  /** The node as it should be drawn: at its dragged position if it is being dragged. */
  apply<T extends Point & { id: string }>(node: T): T {
    const p = this.positions.get(node.id);
    return p && (p.x !== node.x || p.y !== node.y) ? { ...node, x: p.x, y: p.y } : node;
  }
}
