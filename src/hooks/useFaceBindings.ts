import { useEffect, useRef, useState } from "react";
import type { Rect } from "@/lib/facePlacement";
import { bindMatchesToTracks, LATE_BIND_MS, type FaceBindings } from "@/lib/hudState";

// A track with no name is looked at again at most this often, and each track at most this many
// times, so a face recognition can't make out doesn't keep the detector busy.
const IDENTIFY_INTERVAL_MS = 1500;
const MAX_IDENTIFY_ATTEMPTS = 2;

/**
 * Which recognised person each tracked face is. Names are attached to tracker ids when a
 * recognition result arrives (see bindMatchesToTracks) and stay with that id, so a label can't
 * slide onto a different person who moves into the same place. A face that appears afterwards
 * has no name yet: `identifyNewFaces` is asked to run recognition for it.
 */
export function useFaceBindings(
  trackedFaces: { id: number; box: Rect }[],
  matches: { box?: Rect }[],
  /** Runs recognition now; returns false when it couldn't start (busy), so the try isn't counted. */
  identifyNewFaces?: () => boolean,
): FaceBindings {
  const [bindings, setBindings] = useState<FaceBindings>({});
  const bindingsRef = useRef(bindings);
  const trackedRef = useRef(trackedFaces);
  trackedRef.current = trackedFaces;
  const matchesRef = useRef(matches);
  matchesRef.current = matches;
  const boxesRef = useRef<(Rect | undefined)[]>([]);
  const recognisedAtRef = useRef(0);
  const seenIdsRef = useRef<Set<number>>(new Set());
  const attemptsRef = useRef<Map<number, number>>(new Map());
  const lastAttemptAtRef = useRef(0);
  const identifyRef = useRef(identifyNewFaces);
  identifyRef.current = identifyNewFaces;

  const update = (next: FaceBindings) => {
    if (next === bindingsRef.current) return;
    bindingsRef.current = next;
    setBindings(next);
  };

  // A new recognition result: start again from the faces the tracker sees right now. Saving a
  // stranger rewrites the matches but keeps each box object, so that is not a new recognition.
  useEffect(() => {
    const boxes = matches.map((match) => match.box);
    const sameRecognition =
      boxes.length === boxesRef.current.length && boxes.every((box, index) => box === boxesRef.current[index]);
    if (sameRecognition) return;
    boxesRef.current = boxes;
    recognisedAtRef.current = Date.now();
    update(bindMatchesToTracks(trackedRef.current, matches, {}));
  }, [matches]);

  useEffect(() => {
    const now = Date.now();
    // The tracker is paused while a capture is analysed, so it may only see a recognised face
    // once it resumes: join those while the recognition is still recent.
    let current = bindingsRef.current;
    if (now - recognisedAtRef.current <= LATE_BIND_MS) {
      current = bindMatchesToTracks(trackedFaces, matchesRef.current, current);
      update(current);
    }

    // Anyone still without a name, seen on two tracker steps in a row (not a one-frame flicker)
    const waiting = trackedFaces.filter(
      (face) =>
        !(face.id in current) &&
        seenIdsRef.current.has(face.id) &&
        (attemptsRef.current.get(face.id) ?? 0) < MAX_IDENTIFY_ATTEMPTS,
    );
    seenIdsRef.current = new Set(trackedFaces.map((face) => face.id));
    if (waiting.length > 0 && now - lastAttemptAtRef.current >= IDENTIFY_INTERVAL_MS && identifyRef.current?.()) {
      lastAttemptAtRef.current = now;
      for (const face of waiting) attemptsRef.current.set(face.id, (attemptsRef.current.get(face.id) ?? 0) + 1);
    }
  }, [trackedFaces]);

  return bindings;
}
