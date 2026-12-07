import { afterEach, describe, expect, it, vi } from "vitest";
import { focusWhenReady } from "./focus";

/** Runs queued animation frames one at a time, like a browser would. */
function frames() {
  const queue: FrameRequestCallback[] = [];
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    queue.push(callback);
    return queue.length;
  });
  return {
    next: () => queue.shift()?.(0),
    pending: () => queue.length,
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("focusWhenReady", () => {
  it("focuses the element on the first frame when it is already rendered", () => {
    const clock = frames();
    const focus = vi.fn();
    focusWhenReady(() => ({ focus }) as unknown as HTMLElement);
    expect(focus).not.toHaveBeenCalled();
    clock.next();
    expect(focus).toHaveBeenCalledTimes(1);
    expect(clock.pending()).toBe(0);
  });

  it("keeps looking on later frames until the element renders, then stops", () => {
    const clock = frames();
    const focus = vi.fn();
    let rendered = false;
    focusWhenReady(() => (rendered ? ({ focus } as unknown as HTMLElement) : null));
    clock.next();
    clock.next();
    expect(focus).not.toHaveBeenCalled();
    rendered = true;
    clock.next();
    expect(focus).toHaveBeenCalledTimes(1);
    expect(clock.pending()).toBe(0);
  });

  it("gives up after its frames when nothing renders", () => {
    const clock = frames();
    const find = vi.fn(() => undefined);
    focusWhenReady(find, 3);
    for (let i = 0; i < 10; i += 1) clock.next();
    // The first frame and three more.
    expect(find).toHaveBeenCalledTimes(4);
    expect(clock.pending()).toBe(0);
  });
});
