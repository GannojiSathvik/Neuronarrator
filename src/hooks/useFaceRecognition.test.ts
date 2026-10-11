import { renderHook, act, waitFor } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";

// face-api.js pulls in TensorFlow; it is replaced by stubs. detectAllFaces returns whatever
// the multi-face test queues up, through the same .withFaceLandmarks().withFaceDescriptors() chain.
const faceApi = vi.hoisted(() => ({ detections: [] as unknown[] }));
vi.mock("face-api.js", () => {
  const loader = { loadFromUri: vi.fn().mockResolvedValue(undefined) };
  return {
    SsdMobilenetv1Options: vi.fn(),
    TinyFaceDetectorOptions: vi.fn(),
    nets: { ssdMobilenetv1: loader, tinyFaceDetector: loader, faceLandmark68Net: loader, faceRecognitionNet: loader },
    detectSingleFace: vi.fn().mockResolvedValue(undefined),
    detectFaceLandmarks: vi.fn().mockResolvedValue(undefined),
    computeFaceDescriptor: vi.fn().mockResolvedValue(undefined),
    detectAllFaces: vi.fn(() => ({
      withFaceLandmarks: () => ({ withFaceDescriptors: () => Promise.resolve(faceApi.detections) }),
    })),
  };
});

// The saved people are the app's in-memory copy (faceDB.cachedFaces); the hook must only ever
// read that, never wait for the database, while matching.
const PERSON_ID = "00000000-0000-4000-8000-000000000007";
vi.mock("@/lib/faceDatabase", () => ({
  faceDB: {
    cachedFaces: vi.fn().mockReturnValue([]),
    onChange: vi.fn().mockReturnValue(() => undefined),
    addFace: vi.fn().mockResolvedValue("00000000-0000-4000-8000-000000000001"),
    enrollFace: vi.fn().mockResolvedValue("00000000-0000-4000-8000-000000000007"),
    clearAllFaces: vi.fn().mockResolvedValue(undefined),
    updateLastSeen: vi.fn().mockResolvedValue(undefined),
  },
}));
vi.mock("@/lib/libraryStore", () => ({ libraryStore: { reportBackgroundFailure: vi.fn() } }));

import { faceDB } from "@/lib/faceDatabase";
import { libraryStore } from "@/lib/libraryStore";
import { useFaceRecognition } from "./useFaceRecognition";

describe("useFaceRecognition.registerCurrentFace", () => {
  beforeEach(() => {
    vi.mocked(faceDB.addFace).mockClear();
    vi.mocked(faceDB.enrollFace).mockClear();
  });

  it("saves an explicitly passed descriptor even when no unknown face is in state", async () => {
    // This is the "Neuro remember <name>" path: detectAndMatch has just found a face,
    // but its setLastUnknownDescriptor update is not yet visible to the caller's closure.
    const { result } = renderHook(() => useFaceRecognition());
    await waitFor(() => expect(faceDB.cachedFaces).toHaveBeenCalled());
    expect(result.current.lastUnknownDescriptor).toBeNull();

    const descriptor = new Float32Array(128).fill(0.1);
    let success = false;
    await act(async () => {
      success = await result.current.registerCurrentFace("  Ronit ", "Friend", { descriptor });
    });

    expect(success).toBe(true);
    expect(faceDB.addFace).toHaveBeenCalledWith("Ronit", descriptor, "Friend");
    expect(result.current.lastMatch?.name).toBe("Ronit");
  });

  it("returns false without saving when there is no descriptor at all", async () => {
    const { result } = renderHook(() => useFaceRecognition());

    let success = true;
    await act(async () => {
      success = await result.current.registerCurrentFace("Ronit", "Friend");
    });

    expect(success).toBe(false);
    expect(faceDB.addFace).not.toHaveBeenCalled();
  });

  it("enrolls the face onto an existing Memory-space person when personId is given", async () => {
    const { result } = renderHook(() => useFaceRecognition());
    await waitFor(() => expect(faceDB.cachedFaces).toHaveBeenCalled());

    const descriptor = new Float32Array(128).fill(0.2);
    let success = false;
    await act(async () => {
      success = await result.current.registerCurrentFace("Asha", "Family", { descriptor, personId: PERSON_ID });
    });

    expect(success).toBe(true);
    expect(faceDB.enrollFace).toHaveBeenCalledWith(PERSON_ID, descriptor);
    expect(faceDB.addFace).not.toHaveBeenCalled();
    expect(result.current.lastMatch?.id).toBe(PERSON_ID);
  });
});

describe("useFaceRecognition.detectAndMatchAll", () => {
  // A descriptor that is `offset` away from the all-zero one along the first axis
  const descriptor = (offset: number) => {
    const values = new Float32Array(128);
    values[0] = offset;
    return values;
  };
  const detection = (x: number, size: number, offset: number, score = 0.9) => ({
    detection: { score, box: { x, y: 50, width: size, height: size } },
    descriptor: descriptor(offset),
  });
  const loadedHook = async () => {
    const hook = renderHook(() => useFaceRecognition());
    await act(async () => {
      await hook.result.current.loadModels();
    });
    await waitFor(() => expect(hook.result.current.isModelsLoaded).toBe(true));
    return hook;
  };

  beforeEach(() => {
    vi.mocked(faceDB.updateLastSeen).mockClear();
    vi.mocked(faceDB.updateLastSeen).mockReset().mockResolvedValue(undefined);
    vi.mocked(libraryStore.reportBackgroundFailure).mockClear();
    vi.mocked(faceDB.cachedFaces).mockReturnValue([
      { id: "ronit-id", name: "Ronit", relation: "Friend", descriptor: descriptor(0), lastSeen: new Date(), createdAt: new Date() },
    ]);
  });

  it("matches every face one-to-one, biggest first, and marks each known person as seen", async () => {
    // Two faces both look like Ronit; only the closer one may be him. A third is a stranger.
    faceApi.detections = [detection(500, 120, 0.3), detection(100, 200, 0.1), detection(800, 60, 2)];
    const { result } = renderHook(() => useFaceRecognition());
    await act(async () => {
      await result.current.loadModels();
    });
    await waitFor(() => expect(result.current.isModelsLoaded).toBe(true));

    let matches: Awaited<ReturnType<typeof result.current.detectAndMatchAll>> = null;
    await act(async () => {
      matches = await result.current.detectAndMatchAll(document.createElement("video"));
    });

    expect(matches!.map((match) => [match.name, match.box?.x])).toEqual([
      ["Ronit", 100],
      ["Unknown", 500],
      ["Unknown", 800],
    ]);
    expect(faceDB.updateLastSeen).toHaveBeenCalledTimes(1);
    expect(faceDB.updateLastSeen).toHaveBeenCalledWith("ronit-id");
    // The biggest face is lastMatch; the biggest stranger is the one "remember X" would save
    expect(result.current.lastMatch?.name).toBe("Ronit");
    expect(result.current.lastMatches).toHaveLength(3);
    expect(result.current.lastUnknownDescriptor?.[0]).toBeCloseTo(0.3);
  });

  it("does not offer a small or uncertain stranger for saving", async () => {
    // Both strangers are recognised as unknown, but neither is a good enough signature to enrol
    faceApi.detections = [detection(500, 60, 2), detection(100, 200, 3, 0.4)];
    const { result } = await loadedHook();
    await act(async () => {
      await result.current.detectAndMatchAll(document.createElement("video"));
    });
    expect(result.current.lastMatches.map((match) => match.known)).toEqual([false, false]);
    expect(result.current.lastUnknownDescriptor).toBeNull();
  });

  it("reads the people in memory again on every run, so a person added elsewhere is matched", async () => {
    faceApi.detections = [detection(100, 200, 5)];
    const { result } = await loadedHook();
    let matches: Awaited<ReturnType<typeof result.current.detectAndMatchAll>> = null;
    await act(async () => {
      matches = await result.current.detectAndMatchAll(document.createElement("video"));
    });
    expect(matches![0].known).toBe(false);

    // Saved in the Memory space after this screen opened
    vi.mocked(faceDB.cachedFaces).mockReturnValue([
      { id: "asha-id", name: "Asha", relation: "Family", descriptor: descriptor(5), lastSeen: new Date(), createdAt: new Date() },
    ]);
    await act(async () => {
      matches = await result.current.detectAndMatchAll(document.createElement("video"));
    });
    expect(matches![0].name).toBe("Asha");
  });

  it("gives a second caller the run already in progress instead of nothing", async () => {
    faceApi.detections = [detection(100, 200, 0.1)];
    const { result } = await loadedHook();
    let first: unknown;
    let second: unknown;
    await act(async () => {
      const video = document.createElement("video");
      [first, second] = await Promise.all([
        result.current.detectAndMatchAll(video),
        result.current.detectAndMatchAll(video),
      ]);
    });
    expect(first).not.toBeNull();
    expect(second).toBe(first);
  });

  it("does not wait for the database: a 'last seen' write that never finishes still returns the match", async () => {
    faceApi.detections = [detection(100, 200, 0.1)];
    vi.mocked(faceDB.updateLastSeen).mockReturnValue(new Promise<void>(() => undefined));
    const { result } = await loadedHook();
    let matches: Awaited<ReturnType<typeof result.current.detectAndMatchAll>> = null;
    await act(async () => {
      matches = await result.current.detectAndMatchAll(document.createElement("video"));
    });
    expect(matches![0].name).toBe("Ronit");
    expect(result.current.isProcessing).toBe(false);
  });

  it("keeps the match and reports it when the 'last seen' write fails", async () => {
    faceApi.detections = [detection(100, 200, 0.1)];
    vi.mocked(faceDB.updateLastSeen).mockRejectedValue(new Error("offline"));
    const { result } = await loadedHook();
    let matches: Awaited<ReturnType<typeof result.current.detectAndMatchAll>> = null;
    await act(async () => {
      matches = await result.current.detectAndMatchAll(document.createElement("video"));
    });
    expect(matches![0].known).toBe(true);
    expect(libraryStore.reportBackgroundFailure).toHaveBeenCalledTimes(1);
  });

  it("follows the people in memory: the saved-face count changes when the store says so", async () => {
    let notify = () => {};
    vi.mocked(faceDB.onChange).mockImplementation((listener) => {
      notify = listener;
      return () => undefined;
    });
    const { result } = renderHook(() => useFaceRecognition());
    expect(result.current.storedFacesCount).toBe(1);
    vi.mocked(faceDB.cachedFaces).mockReturnValue([]);
    act(() => notify());
    expect(result.current.storedFacesCount).toBe(0);
  });

  it("says whether forgetting every face worked", async () => {
    const { result } = renderHook(() => useFaceRecognition());
    let cleared = false;
    await act(async () => {
      cleared = await result.current.clearAllFaces();
    });
    expect(cleared).toBe(true);
    vi.mocked(faceDB.clearAllFaces).mockRejectedValueOnce(new Error("offline"));
    const silence = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await act(async () => {
      cleared = await result.current.clearAllFaces();
    });
    silence.mockRestore();
    expect(cleared).toBe(false);
  });
});
