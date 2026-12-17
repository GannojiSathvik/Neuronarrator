import { beforeEach, describe, expect, it, vi } from "vitest";
import { FunctionsHttpError } from "@supabase/supabase-js";
const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@/services/functions", () => ({
  functions: { invoke },
}));
import { analyzeImage } from "./vision";

describe("vision service boundary", () => {
  beforeEach(() => invoke.mockReset());
  it("passes the camera cancellation signal to the transport", async () => {
    const controller = new AbortController();
    invoke.mockResolvedValue({ data: { description: "Desk", priority: 1 }, error: null });
    await analyzeImage("frame", "general", [], "", "", controller.signal);
    expect(invoke.mock.calls[0][1].signal).toBe(controller.signal);
    const pending = analyzeImage("second frame", "general", [], "", "", controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });
  it("preserves valid responses and bounds the request duration", async () => {
    invoke.mockResolvedValue({
      data: { description: "A chair ahead.", priority: 2 },
      error: null,
    });
    expect(await analyzeImage("image")).toEqual({
      description: "A chair ahead.",
      priority: 2,
      text_content: "",
      hazards: [],
    });
    expect(invoke).toHaveBeenCalledWith(
      "analyze-image",
      expect.objectContaining({ timeout: 12_000 }),
    );
  });
  it.each([
    null,
    { description: "A chair.", priority: 99 },
    { description: {}, priority: 1 },
    { description: "A chair.", priority: 2, hazards: "fire" },
  ])(
    "rejects malformed model output instead of presenting it as a result",
    async (data) => {
      invoke.mockResolvedValue({ data, error: null });
      await expect(analyzeImage("image")).rejects.toThrow("invalid response");
    },
  );
  it("requires a boolean result when finding an item", async () => {
    invoke.mockResolvedValue({
      data: { description: "Looking for keys.", priority: 1 },
      error: null,
    });
    await expect(analyzeImage("image", "finder")).rejects.toThrow(
      "invalid response",
    );
  });
  it("keeps an explicit not-found response", async () => {
    invoke.mockResolvedValue({
      data: { description: "No keys visible.", priority: 1, found: false },
      error: null,
    });
    expect((await analyzeImage("image", "finder")).found).toBe(false);
  });
  it("surfaces the backend error from an HTTP failure", async () => {
    invoke.mockResolvedValue({
      data: null,
      error: new FunctionsHttpError(
        new Response(JSON.stringify({ error: "Vision service unavailable." }), {
          status: 503,
        }),
      ),
    });
    await expect(analyzeImage("image")).rejects.toThrow(
      "Vision service unavailable.",
    );
  });
});
