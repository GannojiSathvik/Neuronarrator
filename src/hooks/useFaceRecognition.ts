import { useState, useCallback, useRef, useEffect } from 'react';
import { faceDB, type FaceRecord, type RelationType } from '@/lib/faceDatabase';
import { libraryStore } from '@/lib/libraryStore';
import type { Rect } from '@/lib/facePlacement';
import { assignIdentities, isEnrolmentQuality, toFloat32Array } from '@/lib/faceIdentity';
import { detectFacesWithDescriptors, loadFaceModels, MIN_DETECTION_SCORE } from '@/lib/faceModels';
import { pickProminent } from '@/lib/faceTracks';

// Time thresholds for contextual announcements
const DAYS_THRESHOLD = 3;

export interface FaceContext {
  name: string;
  relation: RelationType;
  lastSeen: Date;
  daysSinceLastSeen: number;
  isLongAbsence: boolean;
}

export interface FaceMatch {
  name: string;
  known: boolean;
  descriptor?: Float32Array;
  distance?: number;
  /** The saved person's id (a uuid in public.people). */
  id?: string;
  context?: FaceContext;
  /** Where the face is, in the video's own pixels (joins it to a tracked box for the HUD). */
  box?: Rect;
}

export interface UseFaceRecognitionReturn {
  isModelsLoaded: boolean;
  isLoadingModels: boolean;
  modelLoadError: string | null;
  /** The most prominent face from the last recognition (kept for single-face callers). */
  lastMatch: FaceMatch | null;
  /** Every face from the last recognition, most prominent first. */
  lastMatches: FaceMatch[];
  lastUnknownDescriptor: Float32Array | null;
  isProcessing: boolean;
  storedFacesCount: number;
  detectAndMatch: (videoElement: HTMLVideoElement) => Promise<FaceMatch | null>;
  /** `expectedFaces`: how many faces the live tracker sees, so a missed one is looked for again. */
  detectAndMatchAll: (videoElement: HTMLVideoElement, expectedFaces?: number) => Promise<FaceMatch[] | null>;
  registerCurrentFace: (
    name: string,
    relation: RelationType,
    options?: { descriptor?: Float32Array | null; personId?: string },
  ) => Promise<boolean>;
  loadModels: () => Promise<void>;
  retryLoadModels: () => Promise<void>;
  refreshStoredFaces: () => Promise<void>;
  /** Forget every saved face. Resolves false when the database could not be changed. */
  clearAllFaces: () => Promise<boolean>;
  generateSpeechText: (match: FaceMatch) => string;
}

function daysBetween(date1: Date, date2: Date): number {
  const diffTime = Math.abs(date2.getTime() - date1.getTime());
  return Math.floor(diffTime / (1000 * 60 * 60 * 24));
}

function formatRelationForSpeech(relation: RelationType): string {
  switch (relation) {
    case 'Family': return 'your family member';
    case 'Friend': return 'your friend';
    case 'Doctor': return 'your doctor';
    case 'Colleague': return 'your colleague';
    case 'Stranger': return 'a stranger';
    case 'Acquaintance':
    default: return 'your acquaintance';
  }
}

export function useFaceRecognition(): UseFaceRecognitionReturn {
  const [isModelsLoaded, setIsModelsLoaded] = useState(false);
  const [isLoadingModels, setIsLoadingModels] = useState(false);
  const [modelLoadError, setModelLoadError] = useState<string | null>(null);
  const [lastMatch, setLastMatch] = useState<FaceMatch | null>(null);
  const [lastMatches, setLastMatches] = useState<FaceMatch[]>([]);
  const [lastUnknownDescriptor, setLastUnknownDescriptor] = useState<Float32Array | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [storedFacesCount, setStoredFacesCount] = useState(0);

  const storedFacesRef = useRef<FaceRecord[]>([]);
  // The run in progress, shared with anyone who asks meanwhile (see detectAndMatchAll)
  const inFlightRef = useRef<Promise<FaceMatch[] | null> | null>(null);
  // Mirror of lastUnknownDescriptor so registerCurrentFace sees a descriptor set by a
  // detectAndMatch call that completed in the same tick (before React re-renders)
  const lastUnknownDescriptorRef = useRef<Float32Array | null>(null);

  const updateLastUnknownDescriptor = useCallback((descriptor: Float32Array | null) => {
    lastUnknownDescriptorRef.current = descriptor;
    setLastUnknownDescriptor(descriptor);
  }, []);

  // The saved people come from the copy the app keeps in memory (loaded from Postgres once after
  // sign-in and updated after every change), so reading them never waits for the network.
  const readStoredFaces = useCallback(() => {
    const enrolled = faceDB.cachedFaces().filter(face => !!face.descriptor && !face.isSample);
    storedFacesRef.current = enrolled;
    setStoredFacesCount(enrolled.length);
  }, []);

  const refreshStoredFaces = useCallback(async () => {
    readStoredFaces();
  }, [readStoredFaces]);

  // Follow the copy in memory: a person added, renamed or deleted (or a sign-in/out) shows here
  useEffect(() => {
    readStoredFaces();
    return faceDB.onChange(readStoredFaces);
  }, [readStoredFaces]);

  // Load models sequentially with retry
  const loadModels = useCallback(async () => {
    if (isModelsLoaded || isLoadingModels) return;

    setIsLoadingModels(true);
    setModelLoadError(null);

    const maxRetries = 3;
    let lastError: Error | null = null;

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        console.log(`[Face] Loading models (attempt ${attempt}/${maxRetries})`);
        await loadFaceModels();
        setIsModelsLoaded(true);
        setIsLoadingModels(false);
        setModelLoadError(null);
        await refreshStoredFaces();
        return;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error('Failed to load models');
        console.error(`[Face] Model loading attempt ${attempt} failed:`, error);
        if (attempt < maxRetries) {
          await new Promise(resolve => setTimeout(resolve, 1000 * attempt));
        }
      }
    }

    setModelLoadError(`${lastError?.message || 'Failed to load models'}. Check your internet connection.`);
    setIsLoadingModels(false);
  }, [isModelsLoaded, isLoadingModels, refreshStoredFaces]);

  const generateSpeechText = useCallback((match: FaceMatch): string => {
    if (!match.known) return 'An unknown person is present.';
    if (!match.context) return `${match.name} is here.`;

    const { name, relation, daysSinceLastSeen, isLongAbsence } = match.context;
    const relationText = formatRelationForSpeech(relation);

    if (isLongAbsence) {
      return `${name}, ${relationText}. You haven't seen them in ${daysSinceLastSeen} days.`;
    }
    return `${name}, ${relationText}, is here.`;
  }, []);

  // Main detection and matching pipeline: every face in view (up to MAX_FACES), each matched
  // one-to-one against the saved people. Returns null when it couldn't run (models not loaded,
  // an error) and [] when there is simply nobody in view.
  const runDetectAndMatch = useCallback(async (videoElement: HTMLVideoElement, expectedFaces: number): Promise<FaceMatch[] | null> => {
    setIsProcessing(true);

    try {
      // Take the saved people as they are in memory right now: one added, renamed or deleted in
      // the Memory space since this screen opened must not be matched from an old copy. This is
      // a plain read with no database call, so matching never waits for the network.
      readStoredFaces();

      // SSD MobileNet first, TinyFaceDetector for anyone it missed (see faceModels)
      const detections = await detectFacesWithDescriptors(videoElement, expectedFaces);

      // Reject low-confidence detections (garbage boxes), then keep the most prominent few:
      // landmarks and descriptors already ran, but matching and the HUD stay bounded.
      const faces = pickProminent(
        detections
          .filter(d => d.detection.score >= MIN_DETECTION_SCORE)
          .map(d => {
            const { x, y, width, height } = d.detection.box;
            const box = { x, y, width, height };
            return { box, score: d.detection.score, descriptor: new Float32Array(d.descriptor), clear: isEnrolmentQuality(d.detection.score, box) };
          }),
      );

      if (faces.length === 0) {
        console.log('[Face] No confident faces detected');
        setLastMatch(null);
        setLastMatches([]);
        // Forget the previous stranger so "remember X" can't save an old face under a new name
        updateLastUnknownDescriptor(null);
        return [];
      }

      // Saved people with a usable descriptor, in the same order as their descriptors
      const people: { record: FaceRecord; descriptor: Float32Array }[] = [];
      for (const record of storedFacesRef.current) {
        const descriptor = toFloat32Array(record.descriptor);
        if (descriptor) people.push({ record, descriptor });
        else console.warn(`[Face] Skipping face ${record.name} — invalid descriptor`);
      }

      const assignments = assignIdentities(faces.map(face => face.descriptor), people.map(person => person.descriptor));
      const now = new Date();
      const matches: FaceMatch[] = faces.map((face, index) => {
        const { person, distance, ambiguous } = assignments[index];
        if (ambiguous) console.log(`[Face] Too close to call between two saved people (${distance.toFixed(3)}); left unknown`);
        if (person === null) {
          return { name: 'Unknown', known: false, descriptor: face.descriptor, distance: people.length ? distance : undefined, box: face.box };
        }
        const record = people[person].record;
        const lastSeen = record.lastSeen instanceof Date ? record.lastSeen : new Date(record.lastSeen);
        const daysSinceLastSeen = daysBetween(lastSeen, now);
        return {
          name: record.name,
          known: true,
          distance,
          id: record.id,
          box: face.box,
          context: {
            name: record.name,
            relation: record.relation || 'Acquaintance',
            lastSeen,
            daysSinceLastSeen,
            isLongAbsence: daysSinceLastSeen >= DAYS_THRESHOLD,
          },
        };
      });
      console.log(`[Face] ${matches.length} face(s): ${matches.map(m => `${m.name}${m.distance !== undefined ? ` (${m.distance.toFixed(3)})` : ''}`).join(', ')}`);

      // Never train on an unconfirmed prediction: a false positive would corrupt enrollment.
      // "Last seen" is saved in the background and not waited for: a slow or failed database
      // write must not delay the result or turn a successful match into "no face".
      for (const match of matches) {
        if (!match.known || match.id === undefined) continue;
        faceDB.updateLastSeen(match.id).catch(err => libraryStore.reportBackgroundFailure('Saving when a person was last seen', err));
      }

      // The most prominent face stays lastMatch for single-face callers; the most prominent
      // stranger is the one "neuro remember X" and the Add button save. Only a clear, large
      // enough face may be saved: a poor signature makes that person match strangers later.
      setLastMatch(matches[0]);
      setLastMatches(matches);
      const savable = matches.findIndex((match, index) => !match.known && faces[index].clear);
      updateLastUnknownDescriptor(savable === -1 ? null : matches[savable].descriptor ?? null);

      return matches;
    } catch (error) {
      console.error('[Face] Detection error:', error);
      return null;
    } finally {
      setIsProcessing(false);
    }
  }, [readStoredFaces, updateLastUnknownDescriptor]);

  // A caller that asks while a run is in progress gets that run's result instead of nothing, so
  // a Describe tapped during a background pass still hears who is there.
  const detectAndMatchAll = useCallback((videoElement: HTMLVideoElement, expectedFaces = 0): Promise<FaceMatch[] | null> => {
    if (!isModelsLoaded) {
      console.warn('[Face] Models not loaded yet');
      return Promise.resolve(null);
    }
    if (inFlightRef.current) return inFlightRef.current;
    const run = runDetectAndMatch(videoElement, expectedFaces).finally(() => {
      inFlightRef.current = null;
    });
    inFlightRef.current = run;
    return run;
  }, [isModelsLoaded, runDetectAndMatch]);

  // Single-face form: the most prominent face only, as before multi-face support.
  const detectAndMatch = useCallback(async (videoElement: HTMLVideoElement): Promise<FaceMatch | null> => {
    const matches = await detectAndMatchAll(videoElement);
    return matches?.[0] ?? null;
  }, [detectAndMatchAll]);

  // Register the current unknown face. A caller that already holds a fresh descriptor (e.g. the
  // "Neuro remember <name>" path straight after detectAndMatch) can pass it explicitly; otherwise
  // the ref mirror is used, which already reflects a detectAndMatch that finished this tick.
  // With personId, the face is enrolled onto that existing Memory-space person instead of
  // creating a new record.
  const registerCurrentFace = useCallback(async (
    name: string,
    relation: RelationType,
    options?: { descriptor?: Float32Array | null; personId?: string },
  ): Promise<boolean> => {
    const descriptor = options?.descriptor ?? lastUnknownDescriptorRef.current;
    const personId = options?.personId;
    if (!descriptor) {
      console.warn('[Face] No unknown face to register');
      return false;
    }

    try {
      const id = personId !== undefined
        ? await faceDB.enrollFace(personId, descriptor)
        : await faceDB.addFace(name.trim(), descriptor, relation);
      await refreshStoredFaces();
      updateLastUnknownDescriptor(null);

      const now = new Date();
      const registered: FaceMatch = {
        id,
        name: name.trim(),
        known: true,
        context: {
          name: name.trim(),
          relation,
          lastSeen: now,
          daysSinceLastSeen: 0,
          isLongAbsence: false
        }
      };
      setLastMatch(registered);
      // The saved stranger's tag turns into their name straight away, in the same place
      setLastMatches(matches => matches.map(match =>
        match.descriptor === descriptor ? { ...registered, box: match.box } : match
      ));

      console.log(`[Face] Registered: ${name} (${relation})`);
      return true;
    } catch (error) {
      console.error('[Face] Error registering face:', error);
      return false;
    }
  }, [refreshStoredFaces, updateLastUnknownDescriptor]);

  const clearAllFaces = useCallback(async (): Promise<boolean> => {
    try {
      await faceDB.clearAllFaces();
      await refreshStoredFaces();
      setLastMatch(null);
      setLastMatches([]);
      updateLastUnknownDescriptor(null);
      return true;
    } catch (error) {
      console.error('[Face] Error clearing faces:', error);
      return false;
    }
  }, [refreshStoredFaces, updateLastUnknownDescriptor]);

  const retryLoadModels = useCallback(async () => {
    setModelLoadError(null);
    setIsLoadingModels(false);
    await new Promise(resolve => setTimeout(resolve, 100));
    await loadModels();
  }, [loadModels]);

  return {
    isModelsLoaded,
    isLoadingModels,
    modelLoadError,
    lastMatch,
    lastMatches,
    lastUnknownDescriptor,
    isProcessing,
    storedFacesCount,
    detectAndMatch,
    detectAndMatchAll,
    registerCurrentFace,
    loadModels,
    retryLoadModels,
    refreshStoredFaces,
    clearAllFaces,
    generateSpeechText
  };
}
