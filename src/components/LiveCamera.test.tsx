import { act, render } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { LiveCamera } from "./LiveCamera";

vi.mock("react-webcam", async () => {
  const { forwardRef, useImperativeHandle } = await import("react");
  return {
    default: forwardRef((_props, ref) => {
      useImperativeHandle(ref, () => ({ getScreenshot: () => "frame" }));
      return null;
    }),
  };
});

it.each([true, false])("resumes a pending frame only when scanning remains active (%s)", async (active) => {
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => { finish = resolve; });
  const onCapture = vi.fn().mockReturnValueOnce(pending);
  const camera = (id: number, scanning = true) => (
    <LiveCamera cameraEnabled isAutoCapturing={scanning} smartLoopEnabled
      isAnalyzing={false} priority={0} captureRequestId={id} onCapture={onCapture} />
  );
  const view = render(camera(1));
  view.rerender(camera(2));
  view.rerender(camera(3, active));
  expect(onCapture).toHaveBeenCalledTimes(1);
  await act(async () => { finish(); await pending; });
  expect(onCapture).toHaveBeenCalledTimes(active ? 2 : 1);
  view.unmount();
});
