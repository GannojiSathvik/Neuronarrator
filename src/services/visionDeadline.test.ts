// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { analyzeImage } from "../../supabase/functions/analyze-image/handler";

function analyze() {
  const request = new Request("http://localhost/api/analyze-image", {
    method: "POST",
    body: JSON.stringify({ imageBase64: "AA==" }),
  });
  return analyzeImage(request, () => "mock");
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("aborts a stalled Groq request and retries within the 10 second provider budget", async () => {
  vi.useFakeTimers();
  const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException("Timed out", "TimeoutError")), ms);
    return controller.signal;
  });
  const provider = vi.fn()
    .mockImplementationOnce((_url, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason));
    }))
    .mockResolvedValueOnce(Response.json({
      choices: [{ message: { content: '{"description":"A chair","priority":1}' } }],
    }));
  vi.stubGlobal("fetch", provider);
  const pending = analyze();
  await vi.advanceTimersByTimeAsync(10_000);
  expect((await pending).status).toBe(200);
  expect(timeout.mock.calls).toHaveLength(2);
  expect(timeout.mock.calls[0][0] + timeout.mock.calls[1][0]).toBeLessThanOrEqual(10_000);
  expect(provider.mock.calls[1][0]).toBe(provider.mock.calls[0][0]);
});

it.each([[401, 1], [429, 1], [503, 2]])("limits retries on HTTP %i to %i attempts", async (status, count) => {
  const provider = vi.fn(async () => new Response(null, { status }));
  vi.stubGlobal("fetch", provider);
  expect((await analyze()).status).toBe(503);
  expect(provider).toHaveBeenCalledTimes(count);
});
