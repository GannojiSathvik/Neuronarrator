import { useCallback, useEffect, useRef } from "react";
import { applySpeechPreferences } from "@/lib/speechPreferences";

interface Playback {
  rate?: number;
  pitch?: number;
  onEnd: () => void;
  onError: () => void;
}

// Each owner can cancel its own utterance. Native events may arrive after
// cancellation or even synchronously inside speak().
export function useBrowserSpeech() {
  const active = useRef<SpeechSynthesisUtterance | null>(null);
  const cancel = useCallback(() => {
    if (!active.current) return;
    active.current = null;
    window.speechSynthesis?.cancel();
  }, []);
  useEffect(() => cancel, [cancel]);

  const play = useCallback((text: string, options: Playback) => {
    cancel();
    if (!window.speechSynthesis) return options.onError();
    try {
      const speech = new SpeechSynthesisUtterance(text);
      applySpeechPreferences(speech, options.rate);
      speech.pitch = options.pitch ?? 1;
      const finish = (callback: () => void) => {
        if (active.current !== speech) return;
        active.current = null;
        callback();
      };
      speech.onend = () => finish(options.onEnd);
      speech.onerror = () => finish(options.onError);
      active.current = speech;
      window.speechSynthesis.speak(speech);
    } catch {
      active.current = null;
      options.onError();
    }
  }, [cancel]);

  return { play, cancel };
}
