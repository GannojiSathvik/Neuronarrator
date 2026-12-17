const storageKey = "neuronarrator.speech.v1";

export const voiceLanguages = {
  auto: "Automatic",
  "en-IN": "English (India)",
  "hi-IN": "हिन्दी · Hindi",
  "te-IN": "తెలుగు · Telugu",
};
export const speechRates = [0.75, 1, 1.25, 1.5];

export interface SpeechPreferences {
  language: keyof typeof voiceLanguages;
  rate: number;
}

const defaults: SpeechPreferences = { language: "auto", rate: 1 };
let sessionPreferences: SpeechPreferences | undefined;

export function readSpeechPreferences(): SpeechPreferences {
  if (sessionPreferences) return sessionPreferences;
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? "null");
    if (typeof saved?.language === "string" &&
        Object.keys(voiceLanguages).includes(saved.language) && speechRates.includes(saved.rate)) {
      return { language: saved.language, rate: saved.rate };
    }
  } catch {
    // Browser storage can be blocked or contain stale settings.
  }
  return defaults;
}

export function saveSpeechPreferences(preferences: SpeechPreferences): boolean {
  try {
    localStorage.setItem(storageKey, JSON.stringify(preferences));
    sessionPreferences = undefined;
    return true;
  } catch {
    sessionPreferences = preferences;
    return false;
  }
}

export function applySpeechPreferences(
  speech: SpeechSynthesisUtterance,
  defaultRate = 1,
  preferences = readSpeechPreferences(),
) {
  speech.lang = preferences.language === "auto" ? "en-IN" : preferences.language;
  speech.rate = defaultRate * preferences.rate;
}
