import { expect, it } from 'vitest';
import { projectFaceBox } from './faceBox';
it('positions the detected face after a centered object-cover crop', () => {
  expect(projectFaceBox({ x: 500, y: 200, width: 200, height: 200, videoWidth: 1280, videoHeight: 720 }, 720, 720)).toEqual({ left: 220, top: 200, width: 200, height: 200 });
});
it('clips boxes at the viewport boundary', () => {
  expect(projectFaceBox({ x: 200, y: 200, width: 200, height: 200, videoWidth: 1280, videoHeight: 720 }, 720, 720)).toEqual({ left: 0, top: 200, width: 120, height: 200 });
});
