import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { faceDB } from '@/lib/faceDatabase';
import * as faceapi from 'face-api.js';
import { useFaceRecognition } from './useFaceRecognition';
vi.mock('@/lib/faceDatabase', () => ({ faceDB: { getAllFaces: vi.fn(), clearAllFaces: vi.fn(), enrollFace: vi.fn(), addFace: vi.fn() } }));
const inference = vi.hoisted(() => ({ descriptors: vi.fn() }));
vi.mock('face-api.js', () => ({
  SsdMobilenetv1Options: class {}, TinyFaceDetectorOptions: class {},
  nets: Object.fromEntries(['ssdMobilenetv1', 'tinyFaceDetector', 'faceLandmark68Net', 'faceRecognitionNet'].map(name => [name, { loadFromUri: vi.fn().mockResolvedValue(undefined) }])),
  detectAllFaces: vi.fn(() => ({ withFaceLandmarks: () => ({ withFaceDescriptors: inference.descriptors }) })),
}));
beforeEach(() => {
  vi.mocked(faceDB.getAllFaces).mockResolvedValue([{ id: 1, descriptor: new Float32Array(128), name: 'Friend', relation: 'Friend', lastSeen: new Date(), createdAt: new Date() }]);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
it('clears cached recognition records after storage succeeds', async () => {
  vi.mocked(faceDB.clearAllFaces).mockResolvedValue(undefined);
  const { result } = renderHook(() => useFaceRecognition());
  await waitFor(() => expect(result.current.storedFacesCount).toBe(1));
  await act(async () => { await result.current.clearAllFaces(); });
  expect(result.current.storedFacesCount).toBe(0);
});
it('propagates a deletion failure and preserves the cached faces', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.mocked(faceDB.clearAllFaces).mockRejectedValue(new Error('Storage failed'));
  const { result } = renderHook(() => useFaceRecognition());
  await waitFor(() => expect(result.current.storedFacesCount).toBe(1));
  await act(async () => { await expect(result.current.clearAllFaces()).rejects.toThrow('Storage failed'); });
  expect(result.current.storedFacesCount).toBe(1);
});

it('captures a fresh descriptor and links it to the selected existing profile', async () => {
  const descriptor = new Float32Array(128).fill(0.2);
  inference.descriptors.mockResolvedValue([{ descriptor, detection: { score: 0.95 } }]);
  vi.mocked(faceDB.enrollFace).mockResolvedValue(7);
  const { result } = renderHook(() => useFaceRecognition());
  await act(async () => { await result.current.loadModels(); });
  const video = document.createElement('video');
  Object.defineProperty(video, 'readyState', { value: 2 });
  await act(async () => { expect(await result.current.registerCurrentFace('Sam', 'Friend', 7, video)).toBe(true); });
  expect(faceapi.detectAllFaces).toHaveBeenCalledWith(video, expect.any(Object));
  expect(faceDB.enrollFace).toHaveBeenCalledWith(7, descriptor);
  expect(faceDB.addFace).not.toHaveBeenCalled();
});
it.each([0, 2])('refuses enrollment with %s faces in the fresh frame', async count => {
  vi.mocked(faceDB.enrollFace).mockClear();
  inference.descriptors.mockResolvedValue(Array.from({ length: count }, () => ({ descriptor: new Float32Array(128), detection: { score: 0.95 } })));
  const { result } = renderHook(() => useFaceRecognition());
  await act(async () => { await result.current.loadModels(); });
  const video = document.createElement('video');
  Object.defineProperty(video, 'readyState', { value: 2 });
  await act(async () => { expect(await result.current.registerCurrentFace('Sam', 'Friend', 7, video)).toBe(false); });
  expect(faceDB.enrollFace).not.toHaveBeenCalled();
});
