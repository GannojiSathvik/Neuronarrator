import { useEffect, useRef } from "react";

export interface ScanTurn {
  signal: AbortSignal;
  next: (delay: number) => void;
  narration: () => () => void;
}

interface ScanOptions {
  active: boolean;
  paused: boolean;
  mode: string;
  target: string;
  capture: () => string | null;
  analyze: (frame: string, turn: ScanTurn) => Promise<void>;
  isBusy: () => boolean;
  stopSpeech: () => void;
  onCancel: () => void;
}

// One session owns the next frame and the current deadline. Replacing the
// session retires its callbacks even when a provider ignores cancellation.
export function useScanSession(options: ScanOptions) {
  const latest = useRef(options);
  latest.current = options;
  const { active, paused, mode, target } = options;
  const wasActive = useRef(false);

  useEffect(() => {
    const starting = !wasActive.current;
    wasActive.current = active;
    if (!active || paused) return;

    let timer: number;
    let current: AbortController | undefined;
    let analyzing = false;
    let busySince: number | undefined;

    function schedule(delay: number) {
      window.clearTimeout(timer);
      timer = window.setTimeout(scan, delay);
    }

    function retire() {
      const previous = current;
      current = undefined;
      previous?.abort();
      if (analyzing) latest.current.onCancel();
      analyzing = false;
    }

    function scan() {
      const callbacks = latest.current;
      if (callbacks.isBusy()) {
        busySince ??= Date.now();
        if (Date.now() - busySince < 12_000) {
          schedule(300);
          return;
        }
        callbacks.stopSpeech();
      }
      busySince = undefined;
      const frame = callbacks.capture();
      if (!frame) {
        schedule(300);
        return;
      }

      const controller = new AbortController();
      current = controller;
      analyzing = true;
      const next = (delay: number) => {
        if (current !== controller) return;
        current = undefined;
        analyzing = false;
        schedule(delay);
      };
      timer = window.setTimeout(() => {
        retire();
        schedule(0);
      }, 15_000);

      const narration = () => {
        if (current !== controller) return () => {};
        analyzing = false;
        window.clearTimeout(timer);
        timer = window.setTimeout(() => {
          next(0);
          latest.current.stopSpeech();
        }, 12_000);
        return () => next(300);
      };
      void callbacks.analyze(frame, { signal: controller.signal, next, narration });
    }

    schedule(starting ? 1500 : 300);
    return () => {
      window.clearTimeout(timer);
      retire();
    };
  }, [active, paused, mode, target]);
}
