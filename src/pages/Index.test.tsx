import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import type { ComponentProps } from 'react';
import type { useVoiceCommand } from '@/hooks/useVoiceCommand';
import type { PushToTalkOverlay } from '@/components/PushToTalkOverlay';
import Index from './Index';

const probe = vi.hoisted(() => ({
  capture: vi.fn(() => 'frame'),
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
vi.mock('react-webcam', async () => {
  const { forwardRef, useImperativeHandle } = await import('react');
  return { default: forwardRef((_props, ref) => {
    useImperativeHandle(ref, () => ({ getScreenshot: probe.capture }));
    return <div data-testid="webcam" />;
  }) };
});
vi.mock('@/components/PushToTalkOverlay', () => ({ PushToTalkOverlay: (props: typeof probe.overlay) => { probe.overlay = props; return null; } }));
vi.mock('@/components/AddPersonModal', () => ({ AddPersonModal: () => null }));
vi.mock('@/components/SettingsModal', () => ({ SettingsModal: () => null }));
vi.mock('@/components/FaceRecognitionOverlay', () => ({ FaceRecognitionOverlay: () => null }));

beforeEach(() => { vi.useFakeTimers(); vi.clearAllMocks(); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllEnvs(); });
const advance = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
const mount = () => render(<MemoryRouter><Index /></MemoryRouter>);

it.each(['mode', 'target'])('ignores a pending response after changing the %s and resumes capture', async (change) => {
  mount();
  act(() => probe.overlay.onStartStream());
  if (change === 'target') act(() => probe.commands.onModeSwitch('finder', 'keys'));
  let resolve: (value: unknown) => void;
  probe.analyze.mockImplementationOnce(() => new Promise(r => { resolve = r; }));
  await advance(1500);
  const before = probe.capture.mock.calls.length;
  act(() => probe.commands.onModeSwitch('finder', change === 'target' ? 'wallet' : 'keys'));
  probe.speak.mockClear();
  await act(async () => { resolve({ description: 'OLD RESULT', text_content: '', hazards: [], priority: 3, found: true }); });
  expect(probe.speak).not.toHaveBeenCalled();
  probe.analyze.mockResolvedValueOnce({ description: 'NEW RESULT', text_content: '', hazards: [], priority: 3, found: true });
  await advance(300);
  expect(probe.capture.mock.calls.length).toBeGreaterThan(before);
  expect(probe.analyze.mock.calls[1][4]).toBe(change === 'target' ? 'wallet' : 'keys');
  expect(probe.speak).toHaveBeenCalledWith('NEW RESULT', 8, expect.any(Object));
});

it('announces clear success only after deletion completes', async () => {
  mount();
  let resolve: () => void;
  probe.clear.mockImplementationOnce(() => new Promise<void>(r => { resolve = r; }));
  let pending: unknown;
  act(() => { pending = probe.commands.onClearCommand(); });
  expect(probe.speak).not.toHaveBeenCalled();
  await act(async () => { resolve(); });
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
  await advance(1500);
  expect(view.getByTestId('webcam')).toBeInTheDocument();
  expect(probe.analyze).not.toHaveBeenCalled();
  expect(probe.speak).not.toHaveBeenCalled();
});

it.each(['stop', 'target', 'unmount', 'hidden'])('aborts active vision work on %s', async (event) => {
  const view = mount();
  act(() => probe.overlay.onStartStream());
  let finish!: () => void;
  probe.analyze.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
  await advance(1500);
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
  await act(async () => { finish(); });
  expect(signal?.aborted).toBe(true);
  expect(probe.speak).not.toHaveBeenCalled();
  if (event === 'hidden') expect(view.queryByTestId('webcam')).toBeNull();
});

it('suppresses brief repeats but speaks again after 15 seconds and always repeats warnings', async () => {
  mount();
  act(() => probe.overlay.onStartStream());
  const scan = async (priority: number) => {
    probe.analyze.mockResolvedValueOnce({ description: 'A chair', text_content: '', hazards: [], priority });
    await advance(1500);
    probe.speak.mock.lastCall?.[2]?.onEnd();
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

it('discards the previous warmup timer across stop and restart', async () => {
  probe.capture.mockReturnValueOnce(null);
  mount();
  act(() => probe.overlay.onStartStream());
  await advance(1000);
  act(() => probe.overlay.onStartStream());
  act(() => probe.overlay.onStartStream());
  const initial = probe.capture.mock.calls.length;
  await advance(500);
  expect(probe.capture.mock.calls.length).toBe(initial);
  await advance(1000);
  expect(probe.capture.mock.calls.length).toBe(initial + 1);
});

it('ignores a late speech completion from an earlier session', async () => {
  mount();
  act(() => probe.overlay.onStartStream());
  probe.analyze.mockResolvedValueOnce({ description: 'Desk', text_content: '', hazards: [], priority: 1 });
  await advance(1500);
  const oldEnd = probe.speak.mock.calls[0][2].onEnd;
  act(() => probe.overlay.onStartStream());
  act(() => probe.overlay.onStartStream());
  const initial = probe.capture.mock.calls.length;
  act(() => { oldEnd(); vi.advanceTimersByTime(300); });
  expect(probe.capture.mock.calls.length).toBe(initial);
});

it('retries an unavailable frame and retires a hung analysis before replacing it', async () => {
  mount();
  probe.capture.mockReturnValueOnce(null);
  probe.analyze.mockImplementationOnce(() => new Promise(() => {}));
  probe.analyze.mockResolvedValueOnce({ description: 'Recovered', hazards: [], priority: 1 });
  act(() => probe.overlay.onStartStream());
  await advance(1500);
  expect(probe.analyze).not.toHaveBeenCalled();
  await advance(300);
  const signal = probe.analyze.mock.calls[0][5];
  await advance(15001);
  expect(signal.aborted).toBe(true);
  expect(probe.analyze).toHaveBeenCalledTimes(2);
  expect(probe.speak).toHaveBeenCalledWith('Recovered', 5, expect.any(Object));
});

it('runs only the newest target when retargeted twice, even if the old provider hangs', async () => {
  mount();
  probe.analyze.mockImplementationOnce(() => new Promise(() => {}));
  probe.analyze.mockResolvedValueOnce({ description: 'Phone', hazards: [], priority: 1, found: true });
  act(() => probe.overlay.onStartStream());
  await advance(1500);
  act(() => probe.commands.onModeSwitch('finder', 'wallet'));
  await advance(200);
  act(() => probe.commands.onModeSwitch('finder', 'phone'));
  await advance(300);
  expect(probe.analyze.mock.calls.map(call => call[4])).toEqual(['', 'phone']);
});
