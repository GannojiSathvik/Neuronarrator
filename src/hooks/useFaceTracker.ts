import { useEffect, useRef, useState } from "react";
import * as faceapi from "face-api.js";
import type { Rect, Size } from "@/lib/facePlacement";
import { EMPTY_TRACKER, pickProminent, updateTracks, type TrackerState } from "@/lib/faceTracks";

// Detection only (no landmarks, no descriptor), so it can run several times a second to keep a
// label next to each face. Recognition stays in the slower capture loop.
// The frame is shrunk to inputSize and faces under about 50 px there are missed. At 224 a face
// had to fill roughly a quarter of the frame's width, so a second person sitting further back was
// never tracked (and so never labelled). 416 follows faces about half that size.
const TRACK_OPTIONS = new faceapi.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.35 });
const TRACK_INTERVAL_MS = 250;

export interface TrackedFace {
  /** Stable while the same face stays in view (see src/lib/faceTracks), so overlays don't swap. */
  id: number;
  box: Rect; // in the video's own pixels
  video: Size;
}

/**
 * Every face in view (up to MAX_FACES, biggest first), each with an id that follows it from
 * frame to frame. A face the detector misses is held for TRACK_HOLD_MS so its panel doesn't
 * flicker.
 */
export function useFaceTracker(
  getVideo: () => HTMLVideoElement | null,
  enabled: boolean,
  // True while the capture loop runs full recognition; the two would compete for the GPU.
  isPaused: () => boolean = () => false,
): TrackedFace[] {
  const [faces, setFaces] = useState<TrackedFace[]>([]);
  // Ids keep counting up across restarts (mode switch, video stopped and started), so a name
  // bound to an old id can never land on a new face that happens to get the same number.
  const nextIdRef = useRef(EMPTY_TRACKER.nextId);

  useEffect(() => {
    if (!enabled) {
      setFaces([]);
      return;
    }
    let cancelled = false;
    let timer: number | undefined;
    let state: TrackerState = { tracks: [], nextId: nextIdRef.current };

    const tick = async () => {
      const video = getVideo();
      if (!isPaused() && video && video.readyState >= 2 && video.videoWidth > 0) {
        try {
          const detections = await faceapi.detectAllFaces(video, TRACK_OPTIONS);
          if (cancelled) return;
          const boxes = pickProminent(
            detections.map(({ box: { x, y, width, height }, score }) => ({ box: { x, y, width, height }, score })),
          ).map((face) => face.box);
          state = updateTracks(state, boxes, Date.now());
          nextIdRef.current = state.nextId;
          const size = { width: video.videoWidth, height: video.videoHeight };
          const next = pickProminent(state.tracks).map(({ id, box }) => ({ id, box, video: size }));
          // Skip the re-render when nobody was or is in view (the common idle case)
          setFaces((previous) => (previous.length === 0 && next.length === 0 ? previous : next));
        } catch {
          // Models not ready or no GPU backend: no tracking, panels use their corner layout.
          state = { tracks: [], nextId: state.nextId };
          if (!cancelled) setFaces([]);
        }
      }
      // Schedule after the detection finishes so slow devices never stack up calls.
      if (!cancelled) timer = window.setTimeout(tick, TRACK_INTERVAL_MS);
    };
    tick();

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [enabled, getVideo, isPaused]);

  return faces;
}
