import { useRef, useState } from "react";
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  readSpeechPreferences, saveSpeechPreferences, speechRates, voiceLanguages,
  type SpeechPreferences,
} from "@/lib/speechPreferences";

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  metrics?: {
    completed: number;
    failed: number;
    cancelled: number;
    repeats: number;
    totalMs: number;
  };
}

function SpeechSettings() {
  const [preferences, setPreferences] = useState(readSpeechPreferences);
  const [notice, setNotice] = useState("");

  function update(next: SpeechPreferences) {
    setPreferences(next);
    setNotice(saveSpeechPreferences(next)
      ? "Saved in this browser."
      : "Storage unavailable. Changes apply until you reload.");
  }

  const selectClass = "mt-1 block min-h-11 w-full rounded-lg border border-input bg-background px-3 text-base focus-visible:ring-2 focus-visible:ring-ring";

  return (
    <fieldset className="space-y-3">
      <legend className="font-semibold">Narration and reminders</legend>
      <label className="block text-sm">
        Voice language
        <select
          className={selectClass}
          value={preferences.language}
          onChange={(event) => update({
            ...preferences,
            language: event.target.value as SpeechPreferences["language"],
          })}
        >
          {Object.entries(voiceLanguages).map(([code, label]) => (
            <option key={code} value={code}>{label}</option>
          ))}
        </select>
      </label>
      <label className="block text-sm">
        Speech speed
        <select
          className={selectClass}
          value={preferences.rate}
          onChange={(event) => update({ ...preferences, rate: Number(event.target.value) })}
        >
          {speechRates.map((rate) => (
            <option key={rate} value={rate}>{rate}×</option>
          ))}
        </select>
      </label>
      <p className="text-sm text-muted-foreground">
        Custom settings use your browser’s available voices. Language changes
        pronunciation only. Text stays in its original language and commands use English.
      </p>
      {!window.speechSynthesis && (
        <p className="text-sm">Browser speech is unavailable on this device.</p>
      )}
      <p role="status" className="text-sm">{notice}</p>
    </fieldset>
  );
}

export const SettingsModal = ({ isOpen, onClose, metrics }: SettingsModalProps) => {
  const opener = useRef<HTMLElement | null>(null);
  return (
    <Dialog open={isOpen} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent
        className="max-h-[90dvh] overflow-y-auto"
        onOpenAutoFocus={() => {
          opener.current = document.activeElement as HTMLElement | null;
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          opener.current?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>Live Vision settings</DialogTitle>
          <DialogDescription>Speech changes apply to the next readout.</DialogDescription>
        </DialogHeader>
        <SpeechSettings />
        {metrics && (
          <details className="border-t pt-3 text-sm">
            <summary className="cursor-pointer py-2 font-semibold">Vision performance this session</summary>
            <dl className="grid grid-cols-[1fr_auto] gap-2 tabular-nums">
              <dt>Completed requests</dt><dd>{metrics.completed}</dd>
              <dt>Average response time</dt>
              <dd>{metrics.completed ? Math.round(metrics.totalMs / metrics.completed) + " ms" : "No results yet"}</dd>
              <dt>Failed requests</dt><dd>{metrics.failed}</dd>
              <dt>Cancelled requests</dt><dd>{metrics.cancelled}</dd>
              <dt>Repeated readouts skipped</dt><dd>{metrics.repeats}</dd>
            </dl>
          </details>
        )}
        <section className="space-y-2 border-t pt-4 text-sm" aria-labelledby="vision-help">
          <h3 id="vision-help" className="text-base font-semibold">Using Live Vision</h3>
          <p>Tap the camera area or focus Start NeuroNarrator and press Enter. Allow camera and microphone access when prompted.</p>
          <p>Hold the camera area or hold Space on the voice control. Say “Find my keys”, “Count notes” or “Describe”, then release.</p>
          <p>Choose Stop or say “Neuro stop” to turn off the camera. Press Escape to close settings.</p>
        </section>
        <button
          onClick={onClose}
          className="min-h-11 rounded-xl bg-primary px-4 font-medium text-primary-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          Done
        </button>
      </DialogContent>
    </Dialog>
  );
};
