// The face-api.js networks and detector settings, shared by the live camera (useFaceRecognition)
// and the "Add person" photo in the Memory space, so both produce comparable descriptors.
import * as faceapi from 'face-api.js';
import { isEnrolmentQuality } from './faceIdentity';
import { addMissedFaces } from './faceTracks';

// Model CDN URL
const MODEL_URL = 'https://justadudewhohacks.github.io/face-api.js/models';

// Primary detector: SSD MobileNet (good for frontal faces)
export const SSD_OPTIONS = new faceapi.SsdMobilenetv1Options({ minConfidence: 0.25 });

// Second detector: TinyFaceDetector (better for angled/side faces). The frame is shrunk to
// inputSize and faces under about 50 px there are missed, so 416 (not 320) keeps a second person
// sitting further back in range.
export const TINY_OPTIONS = new faceapi.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.3 });

// Min detection score to proceed with matching (reject garbage detections)
export const MIN_DETECTION_SCORE = 0.35;

// The first inference of each network compiles its GPU shaders, which took 4-12 s in testing and
// landed on the user's first Describe. Run every network once on a blank frame while loading.
async function warmUpModels(): Promise<void> {
  const started = performance.now();
  try {
    const blank = document.createElement('canvas');
    blank.width = 160;
    blank.height = 160;
    await faceapi.detectSingleFace(blank, SSD_OPTIONS);
    await faceapi.detectSingleFace(blank, TINY_OPTIONS);
    // No face on a blank frame, so call the landmark and descriptor networks directly.
    await faceapi.detectFaceLandmarks(blank);
    await faceapi.computeFaceDescriptor(blank);
    console.log(`[Face] Models warmed up in ${Math.round(performance.now() - started)} ms`);
  } catch (error) {
    // Only a speed-up: recognition still works, just slower the first time.
    console.warn('[Face] Warm-up skipped:', error);
  }
}

let loading: Promise<void> | null = null;

/**
 * Load and warm up all four networks once per page. Callers share the same download; a failed
 * attempt is forgotten so the next call tries again.
 */
export function loadFaceModels(): Promise<void> {
  loading ??= (async () => {
    await faceapi.nets.ssdMobilenetv1.loadFromUri(MODEL_URL);
    await faceapi.nets.tinyFaceDetector.loadFromUri(MODEL_URL);
    await faceapi.nets.faceLandmark68Net.loadFromUri(MODEL_URL);
    await faceapi.nets.faceRecognitionNet.loadFromUri(MODEL_URL);
    console.log('[Face] All models loaded (SSD + TinyFace + Landmarks + Recognition)');
    await warmUpModels();
  })().catch((error) => {
    loading = null;
    throw error;
  });
  return loading;
}

/**
 * Every face in the frame with its descriptor. SSD runs first. TinyFaceDetector also runs when
 * SSD found nobody, or found fewer faces than `expectedFaces` (how many the live tracker sees):
 * its extra finds are added, so one detector missing the second person no longer hides them.
 */
export async function detectFacesWithDescriptors(input: faceapi.TNetInput, expectedFaces = 0) {
  // Try SSD MobileNet first (best for frontal faces)
  const detections = (await faceapi
    .detectAllFaces(input, SSD_OPTIONS)
    .withFaceLandmarks()
    .withFaceDescriptors()) ?? [];
  const confident = detections.filter((d) => d.detection.score >= MIN_DETECTION_SCORE).length;
  if (confident >= Math.max(1, expectedFaces)) return detections;

  console.log(`[Face] SSD found ${confident} of ${Math.max(1, expectedFaces)} expected, trying TinyFaceDetector...`);
  const extra = (await faceapi
    .detectAllFaces(input, TINY_OPTIONS)
    .withFaceLandmarks()
    .withFaceDescriptors()) ?? [];
  return addMissedFaces(detections, extra, (d) => d.detection.box);
}

export type SingleFaceResult =
  | { status: 'ok'; descriptor: Float32Array }
  | { status: 'none' }
  | { status: 'many'; count: number }
  /** One face, but too small or too uncertain to make a reliable signature. */
  | { status: 'weak' };

// Extra frames read after the first good one are only averaged in when they are this close to it:
// well inside the 0.55 match threshold, so a different face or a blurred frame is left out.
const SAME_CAPTURE_DISTANCE = 0.45;
const EXTRA_FRAME_GAP_MS = 120;

async function describeOneFrame(input: faceapi.TNetInput): Promise<SingleFaceResult> {
  const faces = (await detectFacesWithDescriptors(input)).filter(
    (d) => d.detection.score >= MIN_DETECTION_SCORE,
  );
  if (faces.length === 0) return { status: 'none' };
  if (faces.length > 1) return { status: 'many', count: faces.length };
  if (!isEnrolmentQuality(faces[0].detection.score, faces[0].detection.box)) return { status: 'weak' };
  return { status: 'ok', descriptor: new Float32Array(faces[0].descriptor) };
}

/** The element-wise mean of several descriptors of the same face. */
export function averageDescriptors(descriptors: Float32Array[]): Float32Array {
  const mean = new Float32Array(descriptors[0].length);
  for (const descriptor of descriptors) {
    for (let i = 0; i < mean.length; i++) mean[i] += descriptor[i] / descriptors.length;
  }
  return mean;
}

/**
 * A descriptor for enrolment: exactly one clear, large enough face must be in the frame.
 * With `extraFrames` (live video only) more frames are read straight after the first and the
 * good ones are averaged, so one blink or blurred frame does not become the saved signature.
 * The first frame alone decides success or failure; extra frames can only refine it.
 */
export async function describeSingleFace(
  input: faceapi.TNetInput,
  extraFrames = 0,
): Promise<SingleFaceResult> {
  const first = await describeOneFrame(input);
  if (first.status !== 'ok' || extraFrames <= 0) return first;

  const samples = [first.descriptor];
  for (let i = 0; i < extraFrames; i++) {
    await new Promise((resolve) => setTimeout(resolve, EXTRA_FRAME_GAP_MS));
    try {
      const next = await describeOneFrame(input);
      if (
        next.status === 'ok' &&
        faceapi.euclideanDistance(first.descriptor, next.descriptor) <= SAME_CAPTURE_DISTANCE
      ) {
        samples.push(next.descriptor);
      }
    } catch (error) {
      console.warn('[Face] Extra enrolment frame skipped:', error);
    }
  }
  console.log(`[Face] Enrolment averaged ${samples.length} frame(s)`);
  return { status: 'ok', descriptor: averageDescriptors(samples) };
}
