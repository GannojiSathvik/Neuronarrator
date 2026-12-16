// Keep the provider contract separate from the HTTP handler for regression tests.
export function buildSpeechRequest(text: string, speaker = "shubh") {
  return {
    text: text.slice(0, 500),
    language_code: "en-IN",
    // Older clients still send v2-only voice names.
    speaker: ["anushka", "abhilash"].includes(speaker) ? "shubh" : speaker,
    model: "bulbul:v3",
    pitch: 0,
    pace: 1.1,
    loudness: 1.5,
    speech_sample_rate: 22050,
    enable_preprocessing: true,
  };
}
