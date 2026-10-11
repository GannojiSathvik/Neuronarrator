// Wording for the "Add person" photo step in the Memory space, kept out of the component so
// each failure case has one tested sentence.

/** Why the camera could not start, from the error getUserMedia rejected with. */
export function cameraErrorMessage(error: unknown): string {
  const name = error instanceof DOMException || error instanceof Error ? error.name : "";
  if (name === "NotAllowedError" || name === "SecurityError")
    return "Camera permission was denied. Allow the camera for this site in your browser, then try again.";
  if (name === "NotFoundError" || name === "OverconstrainedError")
    return "No camera was found on this device.";
  if (name === "NotReadableError" || name === "AbortError")
    return "The camera is being used by another app. Close it and try again.";
  return "The camera could not start. Check that this browser can use a camera.";
}

export const FACE_MESSAGES = {
  unsupported: "This browser cannot use a camera here. You can still add the person without a photo.",
  modelsLoading: "Getting face recognition ready. This needs an internet connection the first time.",
  modelsFailed: "Face recognition could not load. Check your internet connection and take the photo again.",
  notReady: "The camera is still starting. Wait a moment and take the photo again.",
  none: "No face was found. Face the camera in good light and take the photo again.",
  many: "More than one face is in view. Only the person you are adding should be in the photo.",
  weak: "The face is too small or unclear to save. Move closer, face the camera in good light, and take the photo again.",
  captured: "Face captured. It will be saved with this person.",
  failed: "The photo could not be read. Take it again.",
} as const;

export const duplicateFaceMessage = (name: string) =>
  `This face is already saved as ${name}. No new photo was kept.`;
