import { beforeEach, describe, expect, it, vi } from "vitest";

// One queued result per detectAllFaces call, in order.
const frames = vi.hoisted(() => ({ queue: [] as unknown[][] }));

vi.mock("face-api.js", () => ({
  SsdMobilenetv1Options: class {},
  TinyFaceDetectorOptions: class {},
  euclideanDistance: (a: Float32Array, b: Float32Array) =>
    Math.sqrt(a.reduce((sum, value, i) => sum + (value - b[i]) ** 2, 0)),
  detectAllFaces: () => ({
    withFaceLandmarks: () => ({
      withFaceDescriptors: () => Promise.resolve(frames.queue.shift() ?? []),
    }),
  }),
}));

import { averageDescriptors, describeSingleFace } from "./faceModels";

const descriptor = (value: number) => new Float32Array(128).fill(value);
const face = (value: number, score = 0.9, size = 200) => ({
  descriptor: descriptor(value),
  detection: { score, box: { x: 0, y: 0, width: size, height: size } },
});
const input = {} as HTMLVideoElement;

describe("averageDescriptors", () => {
  it("returns the element-wise mean", () => {
    const mean = averageDescriptors([descriptor(0.1), descriptor(0.3)]);
    expect(mean).toHaveLength(128);
    expect(mean[0]).toBeCloseTo(0.2);
    expect(mean[127]).toBeCloseTo(0.2);
  });
});

describe("describeSingleFace", () => {
  beforeEach(() => {
    frames.queue = [];
  });

  it("uses one frame when no extra frames are asked for", async () => {
    frames.queue = [[face(0.1)], [face(0.5)]];
    const result = await describeSingleFace(input);
    expect(result.status).toBe("ok");
    if (result.status === "ok") expect(result.descriptor[0]).toBeCloseTo(0.1);
    expect(frames.queue).toHaveLength(1);
  });

  it("averages the extra frames that show the same face", async () => {
    frames.queue = [[face(0.1)], [face(0.11)], [face(0.12)]];
    const result = await describeSingleFace(input, 2);
    expect(result.status).toBe("ok");
    if (result.status === "ok") expect(result.descriptor[0]).toBeCloseTo(0.11);
  });

  it("leaves out an extra frame that is a different face, weak, or crowded", async () => {
    // 0.9 is far from 0.1; the third frame is too small; the fourth has two faces.
    frames.queue = [[face(0.1)], [face(0.9)], [face(0.1, 0.9, 40)], [face(0.1), face(0.1)]];
    const result = await describeSingleFace(input, 3);
    expect(result.status).toBe("ok");
    if (result.status === "ok") expect(result.descriptor[0]).toBeCloseTo(0.1);
  });

  it("fails on the first frame without reading more", async () => {
    frames.queue = [[face(0.1, 0.9, 40)], [face(0.1)]];
    expect(await describeSingleFace(input, 3)).toEqual({ status: "weak" });
    expect(frames.queue).toHaveLength(1);
  });
});
