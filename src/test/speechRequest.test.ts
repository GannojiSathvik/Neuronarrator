import { describe, expect, it } from "vitest";
import { buildSpeechRequest } from "../../supabase/functions/text-to-speech/request";

describe("Sarvam speech provider contract", () => {
  it("uses the supported v3 model and current REST field names", () => {
    const request = buildSpeechRequest("Connection test.");
    expect(request).toMatchObject({model: "bulbul:v3", text: "Connection test.", language_code: "en-IN", speaker: "shubh"});
    expect(request).not.toHaveProperty("inputs");
    expect(request).not.toHaveProperty("target_language_code");
  });
  it("maps legacy voices to a supported voice without changing the text", () => {
    for (const voice of ["anushka", "abhilash"]) {
      expect(buildSpeechRequest("Hello", voice)).toMatchObject({speaker: "shubh", text: "Hello"});
    }
  });
  it("preserves supported voices and bounds request length", () => {
    expect(buildSpeechRequest("x".repeat(600), "priya")).toMatchObject({speaker: "priya", text: "x".repeat(500)});
  });
});
