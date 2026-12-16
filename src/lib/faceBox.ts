import type { FaceBox } from '@/hooks/useFaceRecognition';

// Match the camera's centered object-cover crop. The video is not mirrored.
export function projectFaceBox(box: FaceBox, width: number, height: number) {
  if (!box.videoWidth || !box.videoHeight) return null;
  const scale = Math.max(width / box.videoWidth, height / box.videoHeight);
  const left = box.x * scale - (box.videoWidth * scale - width) / 2;
  const top = box.y * scale - (box.videoHeight * scale - height) / 2;
  const right = Math.min(width, left + box.width * scale);
  const bottom = Math.min(height, top + box.height * scale);
  return { left: Math.max(0, left), top: Math.max(0, top), width: Math.max(0, right - Math.max(0, left)), height: Math.max(0, bottom - Math.max(0, top)) };
}
