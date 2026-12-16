import { expect, it, vi } from "vitest";
import { analyzeImage } from "../../supabase/functions/analyze-image/handler";

it("reserves time for a fallback within the browser's 12 second limit", async () => {
  const timeouts: number[] = [];
  vi.stubGlobal("AbortSignal", {
    timeout(ms: number) {
      timeouts.push(ms);
      return new AbortController().signal;
    },
  });
  const provider = vi.fn()
    .mockRejectedValueOnce(new Error("primary timed out"))
    .mockResolvedValueOnce(Response.json({
      choices: [{ message: { content: '{"description":"A chair","priority":1}' } }],
    }));
  vi.stubGlobal("fetch", provider);
  try {
    const request = new Request("http://localhost/api/analyze-image", {
      method: "POST",
      body: JSON.stringify({ imageBase64: "AA==" }),
    });
    const response = await analyzeImage(request, () => "mock");
    expect(response.status).toBe(200);
    expect(timeouts).toHaveLength(2);
    expect(timeouts[0] + timeouts[1]).toBeLessThan(12_000);
  } finally {
    vi.unstubAllGlobals();
  }
});
