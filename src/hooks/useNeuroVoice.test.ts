import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useNeuroVoice } from "./useNeuroVoice";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { functions: { invoke: (...args: unknown[]) => invoke(...args) } },
}));

// One list of everything audible right now, across both engines. The rule under test: it never
// holds more than one entry.
let sounding: string[] = [];
const silence = (voice: string) => { sounding = sounding.filter((v) => v !== voice); };

class FakeSource {
  buffer: unknown = null;
  onended: (() => void) | null = null;
  private readonly voice = `server#${++FakeSource.count}`;
  static count = 0;
  static last: FakeSource | null = null;
  connect() {}
  start() {
    sounding.push(this.voice);
    FakeSource.last = this;
  }
  stop() { silence(this.voice); }
  /** The clip played to its end */
  finish() {
    silence(this.voice);
    this.onended?.();
  }
}

class FakeAudioContext {
  state = "running";
  destination = {};
  createBuffer() { return {}; }
  createBufferSource() { return new FakeSource(); }
  decodeAudioData() { return Promise.resolve({ duration: 1 }); }
  resume() { return Promise.resolve(); }
}

class FakeUtterance {
  rate = 1;
  pitch = 1;
  volume = 1;
  onend: (() => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  constructor(public text: string) {}
}

const browserVoice = {
  current: null as FakeUtterance | null,
  speaking: false,
  getVoices: () => [],
  speak(utterance: FakeUtterance) {
    this.current = utterance;
    this.speaking = true;
    sounding.push(`browser:${utterance.text}`);
  },
  cancel() {
    if (this.current) silence(`browser:${this.current.text}`);
    this.current = null;
    this.speaking = false;
  },
  /** The utterance was spoken to its end */
  finish() {
    const utterance = this.current;
    this.cancel();
    utterance?.onend?.();
  },
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

const audio = { data: { audioBase64: btoa("clip") }, error: null };
const setHidden = (hidden: boolean) => {
  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
  document.dispatchEvent(new Event("visibilitychange"));
};

describe("useNeuroVoice: one voice at a time", () => {
  beforeEach(() => {
    sounding = [];
    FakeSource.last = null;
    browserVoice.cancel();
    invoke.mockReset();
    vi.stubGlobal("AudioContext", FakeAudioContext);
    vi.stubGlobal("speechSynthesis", browserVoice);
    vi.stubGlobal("SpeechSynthesisUtterance", FakeUtterance);
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    cleanup();
    setHidden(false);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("stops the server voice when a new line starts, and plays only the new one", async () => {
    invoke.mockResolvedValue(audio);
    const { result } = renderHook(() => useNeuroVoice());
    await act(async () => { await result.current.speak("first line"); });
    expect(sounding).toEqual(["server#" + FakeSource.count]);
    await act(async () => { await result.current.speak("second line"); });
    expect(sounding).toEqual(["server#" + FakeSource.count]);
  });

  it("never plays a server reply that arrives after a newer line has started", async () => {
    const slow = deferred<typeof audio>();
    invoke.mockReturnValueOnce(slow.promise).mockResolvedValue(audio);
    const { result } = renderHook(() => useNeuroVoice());
    let first!: Promise<void>;
    act(() => { first = result.current.speak("slow line"); });
    await act(async () => { await result.current.speak("newer line"); });
    const playing = [...sounding];
    await act(async () => { slow.resolve(audio); await first; });
    expect(sounding).toEqual(playing);
    expect(sounding).toHaveLength(1);
  });

  it("stops the server voice before a browser-voice line, and the other way round", async () => {
    invoke.mockResolvedValue(audio);
    const { result } = renderHook(() => useNeuroVoice());
    await act(async () => { await result.current.speak("a description"); });
    await act(async () => { await result.current.speak("Finder, keys.", 6, { engine: "browser" }); });
    expect(sounding).toEqual(["browser:Finder, keys."]);
    expect(invoke).toHaveBeenCalledTimes(1);
    await act(async () => { await result.current.speak("the next description"); });
    expect(sounding).toEqual(["server#" + FakeSource.count]);
  });

  it("silences browser speech started elsewhere while the server voice was loading", async () => {
    const slow = deferred<typeof audio>();
    invoke.mockReturnValueOnce(slow.promise);
    const { result } = renderHook(() => useNeuroVoice());
    let line!: Promise<void>;
    act(() => { line = result.current.speak("a description"); });
    browserVoice.speak(new FakeUtterance("spoken by other code"));
    await act(async () => { slow.resolve(audio); await line; });
    expect(sounding).toEqual(["server#" + FakeSource.count]);
  });

  it("falls back to the browser voice alone when the server voice fails", async () => {
    invoke.mockResolvedValue({ data: null, error: new Error("boom") });
    const { result } = renderHook(() => useNeuroVoice());
    await act(async () => { await result.current.speak("a description"); });
    expect(sounding).toEqual(["browser:a description"]);
  });

  it("calls onEnd once for a line that finishes and never for one that was interrupted", async () => {
    invoke.mockResolvedValue(audio);
    const interrupted = vi.fn();
    const finished = vi.fn();
    const { result } = renderHook(() => useNeuroVoice());
    await act(async () => { await result.current.speak("first", 5, { onEnd: interrupted }); });
    const firstSource = FakeSource.last!;
    await act(async () => { await result.current.speak("Describe.", 6, { engine: "browser", onEnd: finished }); });
    expect(result.current.isBusy()).toBe(true);
    act(() => browserVoice.finish());
    firstSource.onended?.();
    expect(interrupted).not.toHaveBeenCalled();
    expect(finished).toHaveBeenCalledTimes(1);
    expect(result.current.isBusy()).toBe(false);
    expect(sounding).toEqual([]);
  });

  it("stays quiet in a background tab and stops talking when the tab is hidden", async () => {
    invoke.mockResolvedValue(audio);
    const { result } = renderHook(() => useNeuroVoice());
    await act(async () => { await result.current.speak("a description"); });
    expect(sounding).toHaveLength(1);
    act(() => setHidden(true));
    expect(sounding).toEqual([]);
    await act(async () => { await result.current.speak("said in the background"); });
    await act(async () => { await result.current.speak("Describe.", 6, { engine: "browser" }); });
    expect(sounding).toEqual([]);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(result.current.isBusy()).toBe(false);
  });
});
