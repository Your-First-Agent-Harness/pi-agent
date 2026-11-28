import { describe, expect, it } from "vitest";
import { BEGIN_SYNC, DiffRenderer, END_SYNC, Viewport, diffLines } from "../src/tui/index.ts";

function occurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

describe("line-level diff (D78)", () => {
  it("reports only changed rows", () => {
    const updates = diffLines(["a", "b", "c"], ["a", "B", "c"]);
    expect(updates).toEqual([{ row: 1, text: "B", clear: false }]);
  });

  it("emits clear rows when the new frame is shorter", () => {
    const updates = diffLines(["a", "b", "c", "d"], ["a", "b"]);
    expect(updates).toEqual([
      { row: 2, text: "", clear: true },
      { row: 3, text: "", clear: true },
    ]);
  });

  it("returns no updates for identical frames", () => {
    expect(diffLines(["x", "y"], ["x", "y"])).toEqual([]);
  });
});

describe("DiffRenderer minimal output (D78)", () => {
  it("full redraw on the first frame with synchronized wrapper", () => {
    const renderer = new DiffRenderer();
    const frame = renderer.render(["line-0", "line-1"]);
    expect(frame.fullRedraw).toBe(true);
    expect(frame.output.startsWith("\x1b[?2026h")).toBe(true);
    expect(frame.output.endsWith("\x1b[?2026l")).toBe(true);
    // 两行都发出，且定位到第 1、2 行
    expect(frame.output).toContain("\x1b[1;1Hline-0");
    expect(frame.output).toContain("\x1b[2;1Hline-1");
    expect(frame.output).toContain("\x1b[K");
  });

  it("emits zero bytes when nothing changed", () => {
    const renderer = new DiffRenderer();
    renderer.render(["same"]);
    const frame = renderer.render(["same"]);
    expect(frame.output).toBe("");
    expect(frame.updates).toEqual([]);
    expect(frame.fullRedraw).toBe(false);
  });

  it("sends only the changed row and fewer bytes than a full redraw", () => {
    const renderer = new DiffRenderer();
    const first = renderer.render(["alpha", "beta", "gamma"]);
    const second = renderer.render(["alpha", "BETA", "gamma"]);

    expect(second.fullRedraw).toBe(false);
    expect(second.updates).toHaveLength(1);
    expect(second.output).toContain("\x1b[2;1HBETA\x1b[K");
    expect(second.output).not.toContain("alpha");
    expect(second.output.length).toBeLessThan(first.output.length);
    // 仍然包且只包一次同步标记
    expect(occurrences(second.output, BEGIN_SYNC)).toBe(1);
    expect(occurrences(second.output, END_SYNC)).toBe(1);
  });

  it("forceRedraw re-emits every row after reset", () => {
    const renderer = new DiffRenderer();
    renderer.render(["a", "b"]);
    const forced = renderer.forceRedraw(["a", "b"]);
    expect(forced.fullRedraw).toBe(true);
    expect(forced.updates).toHaveLength(2);

    renderer.reset();
    const afterReset = renderer.render(["a"]);
    expect(afterReset.fullRedraw).toBe(true);
  });

  it("clears leftover rows after shrinking inside one synced frame", () => {
    const renderer = new DiffRenderer();
    renderer.render(["a", "b", "c"]);
    const shrunk = renderer.render(["a"]);
    expect(shrunk.updates.map((u) => u.row)).toEqual([1, 2]);
    expect(shrunk.updates.every((u) => u.clear)).toBe(true);
    // 清屏行也走同一帧的同步包裹
    expect(occurrences(shrunk.output, BEGIN_SYNC)).toBe(1);
  });
});

describe("Viewport app-owned scrolling (D78)", () => {
  it("slices the visible window and clamps offsets", () => {
    const viewport = new Viewport(3, ["l0", "l1", "l2", "l3", "l4"]);
    expect(viewport.visibleLines()).toEqual(["l0", "l1", "l2"]);
    expect(viewport.canScrollUp).toBe(false);

    viewport.scrollDown(2);
    expect(viewport.visibleLines()).toEqual(["l2", "l3", "l4"]);
    expect(viewport.canScrollDown).toBe(false);

    // 越过底部不产生空白行
    viewport.scrollDown(10);
    expect(viewport.scrollOffset).toBe(2);
    expect(viewport.visibleLines()).toEqual(["l2", "l3", "l4"]);

    viewport.scrollUp(1);
    expect(viewport.visibleLines()).toEqual(["l1", "l2", "l3"]);
    viewport.scrollUp(10);
    expect(viewport.scrollOffset).toBe(0);
  });

  it("jumps to bottom and re-clamps after content shrinks", () => {
    const viewport = new Viewport(2, ["a", "b", "c", "d"]);
    viewport.scrollToBottom();
    expect(viewport.visibleLines()).toEqual(["c", "d"]);
    viewport.setContent(["a"]);
    expect(viewport.scrollOffset).toBe(0);
    expect(viewport.visibleLines()).toEqual(["a"]);
  });

  it("integrates with DiffRenderer: scrolling updates only viewport rows", () => {
    const renderer = new DiffRenderer();
    const viewport = new Viewport(2, ["r0", "r1", "r2", "r3"]);
    renderer.render(viewport.visibleLines());
    viewport.scrollDown(1);
    const frame = renderer.render(viewport.visibleLines());
    // 两行窗口内容全换（r1/r2），但输出仍远小于重建整个组件树的全量帧
    expect(frame.updates).toHaveLength(2);
    expect(frame.output).toContain("r2");
    expect(frame.output).not.toContain("r0");
  });
});
