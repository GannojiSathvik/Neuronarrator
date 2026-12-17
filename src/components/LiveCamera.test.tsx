import { render } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { createRef } from "react";
import { LiveCamera, type LiveCameraRef } from "./LiveCamera";

vi.mock("react-webcam", async () => {
  const { forwardRef, useImperativeHandle } = await import("react");
  return {
    default: forwardRef((_props, ref) => {
      useImperativeHandle(ref, () => ({ getScreenshot: () => "frame" }));
      return null;
    }),
  };
});

it("exposes a frame only while the webcam is mounted", () => {
  const ref = createRef<LiveCameraRef>();
  const camera = (active: boolean) => (
    <LiveCamera ref={ref} isAutoCapturing={active} isAnalyzing={false} priority={0} />
  );
  const view = render(camera(false));
  expect(ref.current.capture()).toBeNull();
  view.rerender(camera(true));
  expect(ref.current.capture()).toBe("frame");
  view.rerender(camera(false));
  expect(ref.current.capture()).toBeNull();
  view.unmount();
});
