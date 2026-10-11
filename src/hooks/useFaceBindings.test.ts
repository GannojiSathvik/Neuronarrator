import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useFaceBindings } from "./useFaceBindings";

const leftBox = { x: 100, y: 100, width: 200, height: 200 };
const rightBox = { x: 800, y: 120, width: 180, height: 180 };
type Props = { tracked: { id: number; box: typeof leftBox }[]; matches: { box?: typeof leftBox }[] };

describe("useFaceBindings", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(100_000);
  });
  afterEach(() => vi.useRealTimers());

  const render = (initial: Props, identify = vi.fn(() => true)) => ({
    identify,
    ...renderHook(({ tracked, matches }: Props) => useFaceBindings(tracked, matches, identify), { initialProps: initial }),
  });

  it("binds a recognition result to the tracks in view when it arrives", () => {
    const matches = [{ box: leftBox }, { box: rightBox }];
    const { result } = render({ tracked: [{ id: 1, box: rightBox }, { id: 2, box: leftBox }], matches });
    expect(result.current).toEqual({ 1: 1, 2: 0 });
  });

  it("does not move a name onto a newcomer once the recognition is old", () => {
    const matches = [{ box: leftBox }];
    const { result, rerender } = render({ tracked: [{ id: 1, box: leftBox }], matches });
    expect(result.current).toEqual({ 1: 0 });
    // The recognised person leaves; much later someone else sits in the same place
    vi.setSystemTime(130_000);
    rerender({ tracked: [{ id: 2, box: leftBox }], matches });
    expect(result.current).toEqual({ 1: 0 });
    expect(2 in result.current).toBe(false);
  });

  it("joins a face the tracker only picks up just after the recognition", () => {
    const matches = [{ box: leftBox }];
    const { result, rerender } = render({ tracked: [], matches });
    expect(result.current).toEqual({});
    vi.setSystemTime(102_000);
    rerender({ tracked: [{ id: 5, box: leftBox }], matches });
    expect(result.current).toEqual({ 5: 0 });
  });

  it("keeps the bindings when a stranger is saved (same boxes, new match objects)", () => {
    const matches = [{ box: leftBox }];
    const { result, rerender } = render({ tracked: [{ id: 1, box: leftBox }], matches });
    const before = result.current;
    rerender({ tracked: [{ id: 1, box: rightBox }], matches: [{ box: leftBox }] });
    expect(result.current).toBe(before);
  });

  it("asks for recognition when a new face has been in view for two tracker steps", () => {
    const matches = [{ box: leftBox }];
    const { identify, rerender } = render({ tracked: [{ id: 1, box: leftBox }], matches });
    vi.setSystemTime(130_000);
    rerender({ tracked: [{ id: 1, box: leftBox }, { id: 2, box: rightBox }], matches });
    expect(identify).not.toHaveBeenCalled(); // first sighting could be a flicker
    rerender({ tracked: [{ id: 1, box: leftBox }, { id: 2, box: rightBox }], matches });
    expect(identify).toHaveBeenCalledTimes(1);
  });

  it("gives up on a face recognition cannot make out after two tries", () => {
    const matches = [{ box: leftBox }];
    const { identify, rerender } = render({ tracked: [{ id: 1, box: leftBox }], matches });
    for (let step = 0; step < 10; step++) {
      vi.setSystemTime(130_000 + step * 2000);
      rerender({ tracked: [{ id: 1, box: leftBox }, { id: 2, box: rightBox }], matches });
    }
    expect(identify).toHaveBeenCalledTimes(2);
  });

  it("does not count a try that could not start", () => {
    const matches = [{ box: leftBox }];
    const busy = vi.fn(() => false);
    const { rerender } = render({ tracked: [{ id: 1, box: leftBox }], matches }, busy);
    for (let step = 0; step < 6; step++) {
      vi.setSystemTime(130_000 + step * 2000);
      rerender({ tracked: [{ id: 1, box: leftBox }, { id: 2, box: rightBox }], matches });
    }
    expect(busy.mock.calls.length).toBeGreaterThan(2);
  });
});
