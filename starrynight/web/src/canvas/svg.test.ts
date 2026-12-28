import { describe, expect, it } from "vitest";
import type { BoardNode } from "@/contracts/board";
import { boardToSvg, escapeXml, strokePath, wrapText } from "./svg";

const base = { id: "n", x: 10, y: 20, rotation: 0, scaleX: 1, scaleY: 1, createdBy: "u", createdAt: 0, updatedAt: 0 };
const area = { x: 0, y: 0, width: 100, height: 50 };
const measure = (t: string) => t.length * 10;
const parse = (svg: string) => new DOMParser().parseFromString(svg, "image/svg+xml");

describe("strokePath", () => {
  it("draws nothing, a point, a line and a smooth curve", () => {
    expect(strokePath([])).toBe("");
    expect(strokePath([1, 2])).toBe("M1 2");
    expect(strokePath([0, 0, 5, 5])).toBe("M0 0L5 5");
    const d = strokePath([0, 0, 10, 0, 20, 10, 30, 10]);
    expect(d).toMatch(/^M0 0Q.*C.*Q.* 30 10$/);
  });
  it("survives repeated points", () => expect(strokePath([1, 1, 1, 1, 1, 1])).not.toContain("NaN"));
});

describe("wrapText", () => {
  it("wraps on words and keeps line breaks", () => expect(wrapText("aa bb cc\ndd", 55, 9, measure)).toEqual(["aa bb", "cc", "dd"]));
  it("splits a word that is wider than the note", () => expect(wrapText("abcdefgh", 30, 9, measure)).toEqual(["abc", "def", "gh"]));
  it("ends with an ellipsis when it doesn't fit", () => expect(wrapText("aa bb cc", 30, 2, measure)).toEqual(["aa", "bb…"]));
});

describe("boardToSvg", () => {
  it("draws every node type as valid XML", () => {
    const nodes = [
      { ...base, type: "rect", width: 10, height: 10, fill: "transparent", stroke: "#000", strokeWidth: 2, rotation: 45 },
      { ...base, type: "ellipse", width: 10, height: 20, fill: "#fff", stroke: "#000", strokeWidth: 2 },
      { ...base, type: "stroke", points: [0, 0, 5, 5], color: "#f00", width: 3, opacity: 1, scaleX: 2 },
      { ...base, type: "arrow", points: [0, 0, 10, 0], stroke: "#000", strokeWidth: 2 },
      { ...base, type: "sticky", width: 90, height: 90, text: `<b> & "x"`, color: "#ff0" },
      { ...base, type: "image", width: 10, height: 10, src: "a", assetId: "a" },
      { ...base, type: "image", width: 10, height: 10, src: "missing", assetId: "b" },
      { ...base, type: "from-the-future" },
    ] as unknown as BoardNode[];
    const doc = parse(boardToSvg(nodes, area, { images: new Map([["a", "data:image/png;base64,AA"]]), measure }));
    expect(doc.querySelector("parsererror")).toBeNull();
    expect(doc.querySelectorAll("g")).toHaveLength(7);
    expect(doc.querySelector("image")!.getAttribute("href")).toBe("data:image/png;base64,AA");
    expect(doc.querySelector("text")!.textContent).toBe(`<b> &"x"`);
    expect(doc.querySelector("g")!.getAttribute("transform")).toBe("translate(10 20) rotate(45)");
  });

  it("can be transparent and scaled", () => {
    const svg = boardToSvg([], area, { background: null, width: 200, height: 100 });
    expect(svg).toContain('width="200" height="100" viewBox="0 0 100 50"');
    expect(svg).not.toContain("<rect");
  });

  it("does not let node text or colours break out of the markup", () => {
    const evil = { ...base, type: "rect", width: 1, height: 1, fill: `"/><script>x</script>`, stroke: "#000", strokeWidth: 1 } as BoardNode;
    expect(parse(boardToSvg([evil], area)).querySelector("script")).toBeNull();
    expect(escapeXml("a\u0000b\u0008")).toBe("ab");
  });
});
