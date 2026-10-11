// Deciding who is who when several faces are in view at once.
// Each face's descriptor (128 numbers from the recognition network) is compared with every saved
// person's descriptor. Matching each face on its own could call two faces "Ronit" if both look a
// bit like him, but one person can only be in one place. So the pairs are assigned one-to-one:
// the closest face/person pair overall is locked in first, both leave the pool, then the next
// closest, and so on. Whoever is left over (or only matches above the threshold) is unknown.

/** Below this Euclidean distance two descriptors are the same person (relaxed for phone cameras). */
export const MATCH_THRESHOLD = 0.55;

export function euclideanDistance(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (a.length !== b.length) return Infinity;
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    const diff = a[i] - b[i];
    sum += diff * diff;
  }
  return Math.sqrt(sum);
}

// A wrong name is worse than no name for someone who can't see the face. So a match that is not
// clearly close (CONFIDENT_DISTANCE) must also beat the next saved person by AMBIGUITY_MARGIN;
// when two saved people are about equally near, the face is left unknown. These two numbers are
// judgement calls, not tuned on a labelled dataset.
export const CONFIDENT_DISTANCE = 0.4;
export const AMBIGUITY_MARGIN = 0.06;

export interface IdentityAssignment {
  /** Index into the saved people, or null for an unknown face. */
  person: number | null;
  /** Distance to the assigned person, or to the nearest one for an unknown face (for logs). */
  distance: number;
  /** Left unknown because two saved people were about equally close. */
  ambiguous?: boolean;
}

/**
 * Assign each face to at most one saved person and each person to at most one face, closest
 * pairs first. Greedy on sorted distances: with a handful of faces this gives the same answer
 * as an optimal assignment in practice, and it is easy to reason about.
 */
export function assignIdentities(
  faces: ArrayLike<number>[],
  people: ArrayLike<number>[],
  threshold = MATCH_THRESHOLD,
): IdentityAssignment[] {
  const distances = faces.map((face) => people.map((person) => euclideanDistance(face, person)));
  const pairs: { face: number; person: number; distance: number }[] = [];
  distances.forEach((row, face) =>
    row.forEach((distance, person) => {
      if (distance < threshold) pairs.push({ face, person, distance });
    }),
  );
  pairs.sort((a, b) => a.distance - b.distance);

  const result: IdentityAssignment[] = distances.map((row) => ({ person: null, distance: Math.min(Infinity, ...row) }));
  const takenPeople = new Set<number>();
  for (const pair of pairs) {
    const current = result[pair.face];
    if (current.person !== null || current.ambiguous || takenPeople.has(pair.person)) continue;
    // The next-nearest saved person who is still free to be this face
    const runnerUp = Math.min(
      Infinity,
      ...distances[pair.face].filter((_, person) => person !== pair.person && !takenPeople.has(person)),
    );
    if (pair.distance >= CONFIDENT_DISTANCE && runnerUp - pair.distance < AMBIGUITY_MARGIN) {
      result[pair.face] = { person: null, distance: pair.distance, ambiguous: true };
      continue;
    }
    result[pair.face] = { person: pair.person, distance: pair.distance };
    takenPeople.add(pair.person);
  }
  return result;
}

// A descriptor from a small or uncertain detection is a poor signature: it sits close to many
// faces and makes that person match strangers. Enrolment only accepts a clear, large enough face.
export const ENROL_MIN_SCORE = 0.6;
/** Shorter side of the face box, in the camera's own pixels. */
export const ENROL_MIN_FACE_SIZE = 96;

export function isEnrolmentQuality(score: number, box: { width: number; height: number }): boolean {
  return score >= ENROL_MIN_SCORE && Math.min(box.width, box.height) >= ENROL_MIN_FACE_SIZE;
}

/**
 * Safely reconstruct a Float32Array from a descriptor in any of the shapes it can arrive in:
 * a Float32Array, a regular array of numbers (how Postgres returns it), or a plain object with
 * numeric keys.
 */
export function toFloat32Array(data: unknown): Float32Array | null {
  if (data instanceof Float32Array) return data;
  if (data instanceof ArrayBuffer) return new Float32Array(data);
  if (Array.isArray(data)) return new Float32Array(data);
  if (data && typeof data === 'object') {
    // Plain object with numeric keys from JSON round-trip
    const values = Object.keys(data)
      .sort((a, b) => Number(a) - Number(b))
      .map(k => Number((data as Record<string, unknown>)[k]));
    if (values.length === 128 && values.every(v => !isNaN(v))) {
      return new Float32Array(values);
    }
  }
  return null;
}

/** A usable descriptor is exactly 128 finite numbers. */
export function isValidDescriptor(descriptor: ArrayLike<number>): boolean {
  return descriptor.length === 128 && Array.from(descriptor).every(Number.isFinite);
}

/**
 * The saved person a new face already belongs to, or null. Used before enrolling a photo so the
 * same face is not saved under two names. Sample people and people without a face are skipped.
 */
export function findMatchingPerson<T extends { descriptor?: unknown; isSample?: boolean }>(
  descriptor: ArrayLike<number>,
  people: T[],
  threshold = MATCH_THRESHOLD,
): T | null {
  let best: T | null = null;
  let bestDistance = threshold;
  for (const person of people) {
    if (person.isSample) continue;
    const saved = toFloat32Array(person.descriptor);
    if (!saved) continue;
    const distance = euclideanDistance(descriptor, saved);
    if (distance < bestDistance) {
      best = person;
      bestDistance = distance;
    }
  }
  return best;
}
