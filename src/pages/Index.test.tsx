import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import type { ComponentProps } from 'react';
import type { LiveCamera } from '@/components/LiveCamera';
import type { useVoiceCommand } from '@/hooks/useVoiceCommand';
import type { PushToTalkOverlay } from '@/components/PushToTalkOverlay';
import Index from './Index';

const probe = vi.hoisted(() => ({
  camera: null as ComponentProps<typeof LiveCamera>,
  commands: null as Parameters<typeof useVoiceCommand>[0],
  overlay: null as ComponentProps<typeof PushToTalkOverlay>,
  speak: vi.fn(), stop: vi.fn(), analyze: vi.fn(), clear: vi.fn(),
  idle: () => false,
}));
vi.mock('@/services/vision', () => ({ analyzeImage: probe.analyze }));
vi.mock('@/hooks/useNeuroVoice', () => ({ unlockAudioForMobile: vi.fn(), useNeuroVoice: () => ({ speak: probe.speak, stop: probe.stop, isBusy: probe.idle }) }));
vi.mock('@/hooks/useMemoryLibrary', () => ({ useMemoryLibrary: () => ({ people: [] }) }));
vi.mock('@/hooks/useVoiceCommand', () => ({ useVoiceCommand: (options: typeof probe.commands) => { probe.commands = options; return { forceRestart: vi.fn(), pause: vi.fn() }; } }));
vi.mock('@/hooks/useFaceRecognition', () => ({ useFaceRecognition: () => ({ clearAllFaces: probe.clear, loadModels: vi.fn(), isModelsLoaded: false }) }));
vi.mock('@/hooks/useHaptics', () => ({ useHaptics: () => ({ sosPattern: vi.fn() }) }));
vi.mock('@/hooks/useHapticBraille', () => ({ useHapticBraille: () => ({ stopHaptic: vi.fn(), playHapticMessage: vi.fn() }) }));
vi.mock('@/hooks/useHazardSound', () => ({ useHazardSound: () => ({ playHazardSound: vi.fn() }) }));
vi.mock('@/hooks/useFinderSound', () => ({ useFinderSound: () => ({ playFoundPing: vi.fn(), playNotFoundThrum: vi.fn(), playListeningChime: vi.fn() }) }));
vi.mock('@/components/LiveCamera', async () => {
  const { forwardRef } = await import('react');
  return { LiveCamera: forwardRef((props: typeof probe.camera, _ref) => { probe.camera = props; return null; }) };
});
vi.mock('@/components/PushToTalkOverlay', () => ({ PushToTalkOverlay: (props: typeof probe.overlay) => { probe.overlay = props; return null; } }));
vi.mock('@/components/AddPersonModal', () => ({ AddPersonModal: () => null }));
vi.mock('@/components/SettingsModal', () => ({ SettingsModal: () => null }));
vi.mock('@/components/FaceRecognitionOverlay', () => ({ FaceRecognitionOverlay: () => null }));

beforeEach(() => { vi.useFakeTimers(); vi.clearAllMocks(); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllEnvs(); });
const mount = () => render(<MemoryRouter><Index /></MemoryRouter>);

it.each(['mode', 'target'])('ignores a pending response after changing the %s and resumes capture', async (change) => {
  mount();
  act(() => probe.overlay.onStartStream());
  if (change === 'target') act(() => probe.commands.onModeSwitch('finder', 'keys'));
  let resolve: (value: unknown) => void;
  probe.analyze.mockImplementationOnce(() => new Promise(r => { resolve = r; }));
  let pending: void | Promise<void>;
  act(() => { pending = probe.camera.onCapture('image'); });
  const before = probe.camera.captureRequestId;
  act(() => probe.commands.onModeSwitch('finder', change === 'target' ? 'wallet' : 'keys'));
  probe.speak.mockClear();
  await act(async () => { resolve({ description: 'OLD RESULT', text_content: '', hazards: [], priority: 3, found: true }); await pending; });
  expect(probe.speak).not.toHaveBeenCalled();
  await act(async () => { vi.advanceTimersByTime(300); });
  expect(probe.camera.captureRequestId).toBeGreaterThan(before);
  probe.analyze.mockResolvedValueOnce({ description: 'NEW RESULT', text_content: '', hazards: [], priority: 3, found: true });
  await act(async () => { await probe.camera.onCapture('new image'); });
  expect(probe.speak).toHaveBeenCalledWith('NEW RESULT', 8, expect.any(Object));
});

it('announces clear success only after deletion completes', async () => {
  mount();
  let resolve: () => void;
  probe.clear.mockImplementationOnce(() => new Promise<void>(r => { resolve = r; }));
  let pending: unknown;
  act(() => { pending = probe.commands.onClearCommand(); });
  expect(probe.speak).not.toHaveBeenCalled();
  await act(async () => { resolve(); await pending; });
  expect(probe.speak).toHaveBeenCalledWith('All faces cleared from memory.', 5, {});
});

it('reports deletion failure without announcing success', async () => {
  mount();
  probe.clear.mockRejectedValueOnce(new Error('Storage failed'));
  await act(async () => { await probe.commands.onClearCommand(); });
  expect(probe.speak).toHaveBeenCalledExactlyOnceWith('Could not clear faces. Please try again.', 5, {});
});

it('keeps camera access without requesting vision when the local key is missing', async () => {
  vi.stubEnv('MISSING_LOCAL_VISION', 'true');
  const view = mount();
  expect(view.getByText(/GROQ_API_KEY/)).toBeTruthy();
  act(() => probe.overlay.onStartStream());
  await act(async () => { await probe.camera.onCapture('image'); });
  expect(probe.camera.cameraEnabled).toBe(true);
  expect(probe.analyze).not.toHaveBeenCalled();
  expect(probe.speak).not.toHaveBeenCalled();
});

it.each(['stop', 'target', 'unmount', 'hidden'])('aborts active vision work on %s', async (event) => {
  const view = mount();
  act(() => probe.overlay.onStartStream());
  let finish!: () => void;
  probe.analyze.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
  let pending: void | Promise<void>;
  act(() => { pending = probe.camera.onCapture('frame'); });
  const signal = probe.analyze.mock.calls[0][5];
  act(() => {
    if (event === 'stop') probe.overlay.onStartStream();
    if (event === 'target') probe.commands.onModeSwitch('finder', 'keys');
    if (event === 'unmount') view.unmount();
    if (event === 'hidden') {
      const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      visibility.mockRestore();
    }
  });
  probe.speak.mockClear();
  await act(async () => { finish(); await pending; });
  expect(signal?.aborted).toBe(true);
  expect(probe.speak).not.toHaveBeenCalled();
  if (event === 'hidden') expect(probe.camera.cameraEnabled).toBe(false);
});

it('suppresses brief repeats but speaks again after 15 seconds and always repeats warnings', async () => {
  mount();
  act(() => probe.overlay.onStartStream());
  const scan = async (priority: number) => {
    probe.analyze.mockResolvedValueOnce({ description: 'A chair', text_content: '', hazards: [], priority });
    await act(async () => { await probe.camera.onCapture('frame'); });
  };
  await scan(2);
  await scan(2);
  expect(probe.speak).toHaveBeenCalledTimes(1);
  vi.setSystemTime(Date.now() + 15000);
  await scan(2);
  await scan(9);
  await scan(9);
  expect(probe.speak).toHaveBeenCalledTimes(4);
});
