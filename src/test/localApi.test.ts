// @vitest-environment node
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import type { ServerResponse } from "node:http";
import type { Connect, ViteDevServer } from "vite";
import { afterEach, expect, it, vi } from "vitest";
import { localApi } from "../../server/localApi";

function localPost() {
  const plugin = localApi({ GROQ_API_KEY: "mock", SARVAM_API_KEY: "mock" });
  let handle: Connect.NextHandleFunction;
  const middlewares = { use(fn: Connect.NextHandleFunction) { handle = fn; } };
  if (typeof plugin.configureServer !== "function") throw new Error("Missing middleware");
  plugin.configureServer.call(undefined, { middlewares } as unknown as ViteDevServer);

  return async (route: string, data: object, events = new EventEmitter()) => {
    const request = Object.assign(Readable.from([Buffer.from(JSON.stringify(data))]), {
      method: "POST", url: "/api/" + route, socket: { remoteAddress: "127.0.0.1" },
      headers: { host: "localhost", "content-type": "application/json" },
    });
    const response = Object.assign(events, { statusCode: 200, setHeader: vi.fn(), end: vi.fn() });
    await handle(request as unknown as Connect.IncomingMessage, response as unknown as ServerResponse, vi.fn());
    return response;
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("cancels the active vision provider on disconnect and skips retry", async () => {
  const events = new EventEmitter();
  const provider = vi.fn(async (_url, options) => {
    events.emit("close");
    throw new Error("disconnected");
  });
  vi.stubGlobal("fetch", provider);
  const response = await localPost()("analyze-image", { imageBase64: "AAA" }, events);
  expect(provider.mock.calls[0][1].signal.aborted).toBe(true);
  expect(provider).toHaveBeenCalledOnce();
  expect(response.end).not.toHaveBeenCalled();
});

it("serves repeated synthesized speech locally, separates speakers and expires audio", async () => {
  vi.useFakeTimers();
  const post = localPost();
  const provider = vi.fn(async () => Response.json({ audios: ["ABC"] }));
  vi.stubGlobal("fetch", provider);
  const options = { text: "Ready" };
  expect((await post("text-to-speech", options)).statusCode).toBe(200);
  expect((await post("text-to-speech", options)).statusCode).toBe(200);
  expect(provider).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(2100);
  await post("text-to-speech", { ...options, speaker: "different" });
  expect(provider).toHaveBeenCalledTimes(2);
  vi.advanceTimersByTime(30001);
  await post("text-to-speech", options);
  expect(provider).toHaveBeenCalledTimes(3);
});

it("bounds camera traffic and always analyzes fresh frames after refill", async () => {
  vi.useFakeTimers();
  const post = localPost();
  const provider = vi.fn(async () => Response.json({
    choices: [{ message: { content: '{"description":"Desk","priority":1}' } }],
  }));
  vi.stubGlobal("fetch", provider);
  const frame = { imageBase64: "AAA" };
  for (let i = 0; i < 90; i++) expect((await post("analyze-image", frame)).statusCode).toBe(200);
  expect((await post("analyze-image", frame)).statusCode).toBe(429);
  expect(provider).toHaveBeenCalledTimes(90);
  vi.advanceTimersByTime(60001);
  expect((await post("analyze-image", frame)).statusCode).toBe(200);
});
