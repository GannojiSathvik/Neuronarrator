import { describe, expect, it } from "vitest";
import { cameraErrorMessage, duplicateFaceMessage } from "./faceCapture";

const named = (name: string) => Object.assign(new Error("x"), { name });

describe("cameraErrorMessage", () => {
  it("explains a denied permission", () => {
    expect(cameraErrorMessage(named("NotAllowedError"))).toMatch(/permission was denied/);
  });

  it("explains a missing camera", () => {
    expect(cameraErrorMessage(named("NotFoundError"))).toMatch(/No camera was found/);
  });

  it("explains a camera held by another app", () => {
    expect(cameraErrorMessage(named("NotReadableError"))).toMatch(/another app/);
  });

  it("falls back to a general message for anything else", () => {
    expect(cameraErrorMessage("boom")).toMatch(/could not start/);
  });
});

describe("duplicateFaceMessage", () => {
  it("names the person the face already belongs to", () => {
    expect(duplicateFaceMessage("Arjun")).toContain("already saved as Arjun");
  });
});
