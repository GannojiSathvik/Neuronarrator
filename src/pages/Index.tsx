import { useState, useCallback, useRef, useEffect, useReducer } from "react";
import { useSearchParams } from 'react-router-dom';
import { useMemoryLibrary } from '@/hooks/useMemoryLibrary';
import { useWorkingMemory } from '@/hooks/useWorkingMemory';
import { LiveCamera, type LiveCameraRef } from "@/components/LiveCamera";
import { SettingsModal } from "@/components/SettingsModal";
import { type RelationType } from "@/lib/faceDatabase";
import { AddPersonModal } from "@/components/AddPersonModal";
import { FaceRecognitionOverlay } from "@/components/FaceRecognitionOverlay";
import { HudOverlay } from "@/components/hud/HudOverlay";
import { ControlBar } from "@/components/hud/ControlBar";
import { useFaceTracker } from "@/hooks/useFaceTracker";
import { useFaceBindings } from "@/hooks/useFaceBindings";
import { useScreenSize } from "@/hooks/useScreenSize";
import { useDemoEvents, type DemoNotice } from "@/hooks/useDemoEvents";
import { useNeuroVoice, unlockAudioForMobile } from "@/hooks/useNeuroVoice";
import { useHaptics } from "@/hooks/useHaptics";
import { useHapticBraille } from "@/hooks/useHapticBraille";
import { useHazardSound } from "@/hooks/useHazardSound";
import { useFinderSound } from "@/hooks/useFinderSound";
import { useFaceRecognition } from "@/hooks/useFaceRecognition";
import { useVoiceCommand } from "@/hooks/useVoiceCommand";
import { useVoiceControl, type CommandMode, type FeedbackKind } from "@/hooks/useVoiceControl";
import { HapticBrailleIndicator } from "@/components/HapticBrailleIndicator";
import { PushToTalkOverlay } from "@/components/PushToTalkOverlay";
import { analyzeImage as analyzeImageService, type VisionMode, type KnownFaceInfo, type VisionResponse } from "@/services/vision";
import { Settings } from "lucide-react";
import { cn } from "@/lib/utils";
import { readerSpeech } from "@/lib/readerSpeech";
import { confirmStep } from "@/lib/confirmWindow";
import { shouldSkipRepeat, type SpokenMemory } from "@/lib/novelty";
import { readAutoDescribe, shouldAutoContinue, writeAutoDescribe } from "@/lib/autoDescribe";
import { memoryRepository } from "@/lib/memoryRepository";
import { lastTimeSentence, memoryExcerpt, peopleNamedIn } from "@/lib/memory";
import { buildHudFromDemo, buildHudFromReal, hazardBannerText, type HudHazard, type HudState } from "@/lib/hudState";
import { connectionReducer, INITIAL_CONNECTION, isConnected } from "@/lib/connectionStatus";
import { DEMO_CAPTIONS, readDemoMode, writeDemoMode } from "@/lib/demoSchedule";
import { shouldSpeakMemory } from "@/lib/memoryRepeat";
import { joinReminders, pickReminderPeople, toKnownFaces, unknownFaceCaption, unknownFacePrompt } from "@/lib/multiFace";

// Said instead of "cleared" when the database could not be changed, so nobody is told a face was
// forgotten while it is still saved.
const FACES_NOT_CLEARED = "The saved faces could not be cleared. Check your connection and try again.";

type AnalysisState = "idle" | "analyzing" | "success" | "warning" | "error";

const Index = () => {
  const [params, setParams] = useSearchParams();
  const { people, memories, error: libraryError, warning: libraryWarning } = useMemoryLibrary();
  // Short-term memory of the last few minutes, used to answer spoken questions
  const workingMemory = useWorkingMemory();
  const enrollmentPerson = people.find(person => person.id === params.get('person') && !person.isSample);
  const [requestedName, setRequestedName] = useState('');
  // Only the visible Add button links a face to the ?person= profile. A voice "remember X" or a
  // second stranger must never overwrite that person's saved face.
  const [linkToPerson, setLinkToPerson] = useState(false);
  const linkingPerson = linkToPerson ? enrollmentPerson : undefined;
  const [analysisState, setAnalysisState] = useState<AnalysisState>("idle");
  const [isAutoCapturing, setIsAutoCapturing] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [addPersonOpen, setAddPersonOpen] = useState(false);
  const [captionText, setCaptionText] = useState("");
  const [textContent, setTextContent] = useState("");
  const [priority, setPriority] = useState(0);
  // The latest hazard for the banner; it hides itself 4s after `at`
  const [hazard, setHazard] = useState<HudHazard | undefined>();
  // Backend health for the status pill: "Reconnecting…" after two failed analyze calls in a row
  const [connection, dispatchConnection] = useReducer(connectionReducer, INITIAL_CONNECTION);
  const [captureRequestId, setCaptureRequestId] = useState(0);
  const [cameraEnabled, setCameraEnabled] = useState(false);
  const isAnalyzingRef = useRef(false);
  const isActiveRef = useRef(false);
  const speechStartedAtRef = useRef<number>(0);
  const watchdogTimerRef = useRef<number | null>(null);
  const cameraRef = useRef<LiveCameraRef>(null);
  const lastDescriptionRef = useRef<string>("");
  const captureCountRef = useRef(0);
  const analysisStartedAtRef = useRef<number>(0);
  // Bumped whenever a capture cycle starts or is abandoned (watchdog, stop). An async step
  // that finishes after its cycle was superseded must not speak or touch the loop flags.
  const analysisCycleRef = useRef(0);
  const brailleTimerRef = useRef<number | null>(null);
  const stopStreamRef = useRef<() => void>(() => {});
  // While the add-person review or settings dialog is open, the capture loop must not speak
  // over it or keep sending frames.
  const modalOpenRef = useRef(false);
  modalOpenRef.current = addPersonOpen || settingsOpen;
  // While push-to-talk is held, nothing may be spoken over the mic, so no capture runs
  const pushToTalkHeldRef = useRef(false);

  // Unknown-face pause: suppress TTS for 5s so user can say "neuro remember [name]"
  const unknownFacePauseUntilRef = useRef<number>(0);
  const lastUnknownDescriptorRef = useRef<Float32Array | null>(null);
  const UNKNOWN_FACE_PAUSE_MS = 5000;
  // Spoken once per unknown-face appearance (see unknownFacePrompt): a blind user can't read the caption.

  // Auto-describe off (the default): describe only when asked. Hazards are only detected during
  // a capture, so in this mode there are no continuous hazard alerts between requests.
  const [autoDescribe, setAutoDescribe] = useState(readAutoDescribe);
  const autoDescribeRef = useRef(autoDescribe);
  autoDescribeRef.current = autoDescribe;
  // Set by an explicit request (Describe button, voice, mode switch) and read by the capture it
  // starts: an answer the user asked for is spoken even if it repeats the last one.
  const requestedCaptureRef = useRef(false);

  // Demo mode: scripted people, captions and hazards drive the HUD instead of the camera and the
  // vision service, so the UI can be shown without a backend or a real face. No frames are sent.
  const [demoMode, setDemoMode] = useState(readDemoMode);
  const demoModeRef = useRef(demoMode);
  demoModeRef.current = demoMode;
  const demoActive = demoMode && isAutoCapturing;
  // Demo person id → when their memory was last spoken (at most once a minute)
  const demoMemorySpokenAtRef = useRef(new Map<string, number>());
  const demoHazardUntilRef = useRef(0);

  // What was last said aloud, so a rephrasing of an unchanged scene isn't spoken again
  const lastSpokenRef = useRef<SpokenMemory | null>(null);
  const QUIET_REPEAT_DELAY_MS = 2500;
  // End of that quiet gap; the watchdog must not cut it short
  const quietUntilRef = useRef(0);
  // Familiar faces whose latest memory note was already spoken: person id → last seen. A person
  // gone for PERSON_ABSENCE_RESET_MS counts as a new appearance and is reminded again.
  const announcedPeopleRef = useRef(new Map<string, number>());
  const PERSON_ABSENCE_RESET_MS = 60_000;

  const { speak, stop, isSpeaking, isBusy } = useNeuroVoice();
  const { sosPattern } = useHaptics();
  const { playHapticMessage, stopHaptic, isPlaying: isHapticPlaying, currentChar, currentDots } = useHapticBraille();
  const { playHazardSound, unlock: unlockHazardSound } = useHazardSound();
  const { playFoundPing, playNotFoundThrum, playListeningChime } = useFinderSound();

  // Spoken questions are answered by askQuestion (defined further down, once the camera and
  // speech helpers exist); both voice hooks reach it through this stable callback.
  const askQuestionRef = useRef<(question: string) => void>(() => {});
  const askQuestionStable = useCallback((question: string) => askQuestionRef.current(question), []);
  // Push-to-talk's spoken echo, likewise defined further down (it needs the capture helpers)
  const voiceFeedbackRef = useRef<(text: string, kind: FeedbackKind) => void>(() => {});
  const voiceFeedbackStable = useCallback((text: string, kind: FeedbackKind) => voiceFeedbackRef.current(text, kind), []);

  // Voice control for mode switching (push-to-talk)
  const {
    isListening: isVoiceControlListening,
    isTranscribing: isVoiceControlTranscribing,
    transcript: voiceTranscript,
    commandMode,
    targetItem,
    startListening: startVoiceControl,
    stopListening: stopVoiceControl,
    setCommandMode,
    setTargetItem,
  } = useVoiceControl({ onQuestion: askQuestionStable, speak: voiceFeedbackStable });
  // After release, push-to-talk can take a few seconds to transcribe on the server. Don't start
  // a capture or narrate over it; the command decides what happens next.
  const transcribingRef = useRef(false);
  transcribingRef.current = isVoiceControlTranscribing;

  // Map commandMode to VisionMode
  const mode: VisionMode = commandMode === "currency" ? "currency" 
    : commandMode === "finder" ? "finder" 
    : commandMode === "reader" ? "reader"
    : "general";
  const modeRef = useRef(mode);
  modeRef.current = mode;

  const {
    isModelsLoaded,
    isLoadingModels,
    modelLoadError,
    lastMatch,
    lastMatches,
    lastUnknownDescriptor,
    storedFacesCount,
    detectAndMatchAll,
    registerCurrentFace,
    loadModels,
    retryLoadModels,
    clearAllFaces,
    generateSpeechText
  } = useFaceRecognition();

  // Follow every face (up to 4) a few times a second so each name and memory can sit beside its
  // person instead of covering the view. General mode only: other modes aren't about people.
  const getVideoElement = useCallback(() => cameraRef.current?.getVideoElement() ?? null, []);
  const isTrackerPaused = useCallback(() => isAnalyzingRef.current, []);
  const trackerEnabled = isAutoCapturing && isModelsLoaded && mode === "general" && !demoMode;
  const trackedFaces = useFaceTracker(getVideoElement, trackerEnabled, isTrackerPaused);
  const screen = useScreenSize();
  // Recognition is told how many faces the tracker sees, so one it missed is looked for again.
  const trackedFacesRef = useRef(trackedFaces);
  trackedFacesRef.current = trackedFaces;
  // A name stays with the tracked face it was recognised on (see useFaceBindings). Someone who
  // appears between captures is recognised quietly, so their tag doesn't wait for a Describe.
  const identifyNewFaces = useCallback(() => {
    // A capture runs its own recognition; the Add dialog is saving the cached stranger
    if (isAnalyzingRef.current || modalOpenRef.current) return false;
    const video = cameraRef.current?.getVideoElement();
    if (!video || video.readyState < 2) return false;
    void detectAndMatchAll(video, trackedFacesRef.current.length);
    return true;
  }, [detectAndMatchAll]);
  const faceBindings = useFaceBindings(trackedFaces, lastMatches, identifyNewFaces);

  // Every face match (known or not) goes into working memory; known faces are logged as sightings
  // Every face in view goes into working memory (and saves a sighting), not just the most prominent
  useEffect(() => { lastMatches.forEach(match => workingMemory.recordFace(match)); }, [lastMatches, workingMemory]);

  // Keep ref in sync so handleVoiceRemember doesn't need lastUnknownDescriptor as a dep
  lastUnknownDescriptorRef.current = lastUnknownDescriptor;

  // Load face recognition models lazily
  const modelsLoadedOnce = useRef(false);
  useEffect(() => {
    if (isAutoCapturing && !modelsLoadedOnce.current) {
      modelsLoadedOnce.current = true;
      loadModels();
    }
  }, [isAutoCapturing, loadModels]);

  // Kick the next capture
  const triggerNextCapture = useCallback(() => {
    speechStartedAtRef.current = 0;
    if (isActiveRef.current && !modalOpenRef.current && !isBusy()) {
      setTimeout(() => {
        if (isActiveRef.current && !isAnalyzingRef.current) {
          setCaptureRequestId(prev => prev + 1);
        }
      }, 300);
    }
  }, [isBusy]);

  const onSpeechEnd = useCallback(() => {
    if (!shouldAutoContinue(modeRef.current, autoDescribeRef.current)) {
      speechStartedAtRef.current = 0;
      return;
    }
    triggerNextCapture();
  }, [triggerNextCapture]);

  // One capture the user asked for. Dropped while a capture or speech is in progress — the
  // callers that run after speech (e.g. a mode confirmation's onEnd) ask again once it ends.
  const requestCapture = useCallback(() => {
    if (!isActiveRef.current || modalOpenRef.current) return;
    // The newest request wins: abandon one still in flight (its late result is discarded by the
    // cycle id) instead of ignoring the user's second tap.
    if (isAnalyzingRef.current) {
      analysisCycleRef.current += 1;
      isAnalyzingRef.current = false;
      analysisStartedAtRef.current = 0;
    }
    if (isBusy()) return;
    requestedCaptureRef.current = true;
    speechStartedAtRef.current = 0;
    setCaptureRequestId(prev => prev + 1);
  }, [isBusy]);
  const requestCaptureRef = useRef(requestCapture);
  requestCaptureRef.current = requestCapture;

  // Push-to-talk's echo ("Finder, keys.", "I heard: …") goes through speak() like every other
  // line, on the browser's voice so it starts at once. It used to go straight to speechSynthesis,
  // where it could sound at the same time as the server voice. What was asked for follows it.
  voiceFeedbackRef.current = (text, kind) => {
    const capturesBefore = captureCountRef.current;
    speak(text, 6, {
      engine: "browser",
      onEnd: () => {
        if (autoDescribeRef.current) onSpeechEnd();
        else if (kind === "command" && captureCountRef.current === capturesBefore) requestCaptureRef.current();
      },
    });
  };

  // A mode or finder-target change makes any in-flight capture stale: its result was asked
  // for in the old mode and would talk over the mode confirmation. Abandon it, the same way
  // the watchdog does, so the next capture starts in the new mode.
  const isFirstModeRunRef = useRef(true);
  useEffect(() => {
    if (isFirstModeRunRef.current) {
      isFirstModeRunRef.current = false;
      return;
    }
    analysisCycleRef.current += 1;
    isAnalyzingRef.current = false;
    analysisStartedAtRef.current = 0;
    lastSpokenRef.current = null;
    if (!autoDescribeRef.current) {
      // Without auto-describe a mode switch is itself a request: describe once in the new mode.
      // Push-to-talk's echo asks for the capture itself when it ends; this timer covers a switch
      // whose echo was cut short or never spoken.
      // A hands-free switch already asks once its spoken confirmation ends; don't ask twice.
      const capturesBefore = captureCountRef.current;
      const timer = window.setTimeout(() => {
        if (captureCountRef.current === capturesBefore) requestCaptureRef.current();
      }, 1500);
      return () => window.clearTimeout(timer);
    }
  }, [mode, targetItem]);

  // Voice registration opens the same review/consent step as the visible Add control.
  // If no stranger is cached yet, run a fresh detection first so the dialog has a face to
  // save (otherwise "Neuro remember X" would open a dialog that can only fail).
  const handleVoiceRemember = useCallback(async (name: string) => {
    console.log("[VoiceRemember] Command received for:", name);

    if (!lastUnknownDescriptorRef.current) {
      const video = cameraRef.current?.getVideoElement();
      if (!video || video.readyState < 2 || !isModelsLoaded) {
        speak("I can't see anyone right now. Make sure the camera is on.", 5, {});
        return;
      }

      console.log("[VoiceRemember] No cached descriptor, running fresh detection...");
      // With several people in view, the nearest stranger is the one saved
      const matches = await detectAndMatchAll(video);
      if (!matches?.some(match => !match.known)) {
        const known = matches?.find(match => match.known);
        if (known) {
          speak(`I already know ${known.name}. No need to save again.`, 5, {});
        } else {
          speak("I don't see a face right now. Try facing the camera.", 5, {});
        }
        return;
      }
    }

    setRequestedName(name);
    setLinkToPerson(false);
    setAddPersonOpen(true);
    stop();
  }, [isModelsLoaded, detectAndMatchAll, speak, stop]);

  // When "neuro forget all" was last heard; a misheard phrase must not wipe every face, so it takes two
  const voiceClearArmedAtRef = useRef<number | null>(null);
  const handleVoiceClear = useCallback(() => {
    const { confirmed, armedAt } = confirmStep(voiceClearArmedAtRef.current, Date.now());
    voiceClearArmedAtRef.current = armedAt;
    if (!confirmed) {
      speak("Say neuro forget all again within 5 seconds to delete every saved face.", 5, {});
      return;
    }
    clearAllFaces().then(cleared =>
      speak(cleared ? "All faces cleared from memory." : FACES_NOT_CLEARED, 5, {}));
  }, [clearAllFaces, speak]);

  // Handle mode switching from always-on voice command
  const handleModeSwitch = useCallback((newMode: "standard" | "reader" | "currency" | "finder", item?: string) => {
    console.log("[ModeSwitch] Hands-free mode switch:", newMode, item);
    setCommandMode(newMode as CommandMode);
    // "neuro describe" (= standard) is how a hands-free user asks for a description, so without
    // auto-describe the confirmation is followed by one capture instead of nothing.
    const onConfirmed = () => (autoDescribeRef.current ? onSpeechEnd() : requestCaptureRef.current());
    if (newMode === "finder" && item) {
      setTargetItem(item);
      speak(`Finder Mode. Looking for ${item}.`, 5, { onEnd: onConfirmed });
    } else if (newMode === "currency") {
      speak("Currency Mode. Show me the notes.", 5, { onEnd: onConfirmed });
    } else if (newMode === "reader") {
      speak("Read Mode. Point me at the text.", 5, { onEnd: onConfirmed });
    } else {
      speak("Standard Mode. Describing scene.", 5, { onEnd: onConfirmed });
    }
    // Vibrate for confirmation
    if ("vibrate" in navigator) {
      try { navigator.vibrate([100, 50, 100]); } catch { /* vibration unsupported */ }
    }
  }, [setCommandMode, setTargetItem, speak, onSpeechEnd]);

  const handleVoiceStop = useCallback(() => {
    stopStreamRef.current();
    speak("Stopped. Tap anywhere to start again.", 5, {});
  }, [speak]);

  // Always-on voice command listener (active when scanning, paused during push-to-talk)
  const { isListening: isVoiceListening, lastCommand, forceRestart: forceRestartVoice, pause: pauseVoiceCommand } = useVoiceCommand({
    onRememberCommand: handleVoiceRemember,
    onClearCommand: handleVoiceClear,
    onStopCommand: handleVoiceStop,
    onModeSwitch: handleModeSwitch,
    onQuestion: askQuestionStable,
    enabled: isAutoCapturing && !isVoiceControlListening && !isVoiceControlTranscribing && !addPersonOpen && !settingsOpen,
  });

  // Watchdog
  useEffect(() => {
    if (!isAutoCapturing) {
      if (watchdogTimerRef.current) {
        window.clearInterval(watchdogTimerRef.current);
        watchdogTimerRef.current = null;
      }
      return;
    }

    watchdogTimerRef.current = window.setInterval(() => {
      if (modalOpenRef.current) return;
      if (isAnalyzingRef.current && analysisStartedAtRef.current > 0) {
        const analysisDuration = Date.now() - analysisStartedAtRef.current;
        if (analysisDuration > 15000) {
          console.warn("Watchdog: analysis stuck for 15s+, force-resetting");
          analysisCycleRef.current += 1;
          isAnalyzingRef.current = false;
          analysisStartedAtRef.current = 0;
          if (shouldAutoContinue(modeRef.current, autoDescribeRef.current, false)) {
            setCaptureRequestId(prev => prev + 1);
          } else {
            // Nobody is waiting on a loop: say the request failed rather than retrying unasked
            setAnalysisState("error");
            setCaptionText("That took too long. Tap Describe to try again.");
            speak("That took too long. Tap Describe to try again.", 5, {});
          }
          return;
        }
      }

      if (isActiveRef.current && !isAnalyzingRef.current && !isBusy()) {
        // The watchdog keeps a stalled loop going; without auto-describe there's no loop to keep
        if (!autoDescribeRef.current || Date.now() < quietUntilRef.current) return;
        console.log("Watchdog: forcing next capture");
        setCaptureRequestId(prev => prev + 1);
      } else if (isActiveRef.current && isBusy() && !isSpeaking() && speechStartedAtRef.current > 0) {
        // Only rescue a TTS request stuck loading. Audio that is actually playing has its own
        // safety timer in useNeuroVoice, so a long description is allowed to finish.
        const elapsed = Date.now() - speechStartedAtRef.current;
        if (elapsed > 12000) {
          console.warn("Watchdog: speech stuck loading for 12s+, forcing stop & next capture");
          stop();
          speechStartedAtRef.current = 0;
          if (autoDescribeRef.current) setCaptureRequestId(prev => prev + 1);
        }
      }
    }, 5000);

    return () => {
      if (watchdogTimerRef.current) {
        window.clearInterval(watchdogTimerRef.current);
        watchdogTimerRef.current = null;
      }
    };
  }, [isAutoCapturing, isBusy, isSpeaking, stop, speak]);

  // A spoken question that isn't a mode command ("what am I holding?"): grab the current frame,
  // ask the vision AI, and speak its answer. The newest request wins, like a Describe tap.
  const askQuestion = useCallback(async (question: string) => {
    if (!isActiveRef.current) return;
    if (demoModeRef.current) {
      speak("Demo mode is on, so I can't look right now. Turn it off in Settings to ask me things.", 6, {});
      return;
    }
    const frame = cameraRef.current?.getScreenshot();
    if (!frame) {
      speak("I can't see anything right now. Is the camera on?", 6, {});
      return;
    }
    const cycle = ++analysisCycleRef.current;
    isAnalyzingRef.current = true;
    analysisStartedAtRef.current = Date.now();
    setAnalysisState("analyzing");
    setCaptionText(`You asked: ${question}`);
    setTextContent("");
    speak("Let me look.", 6, {});
    // If faces were just recognised, tell the AI who they are so "who is this?" can be answered
    const knownFaces: KnownFaceInfo[] = toKnownFaces(lastMatches, cameraRef.current?.getVideoElement()?.videoWidth);
    // Memory for the answer: the last few minutes, and saved notes about anyone named in the
    // question, in view, or seen recently. Read before this question is itself recorded.
    const recentContext = workingMemory.summary();
    const personIds = [
      ...peopleNamedIn(question, people).map(person => person.id!),
      ...lastMatches.filter(match => match.known && match.id !== undefined).map(match => match.id!),
      ...workingMemory.recentPeople(),
    ];
    try {
      const personNotes = await memoryRepository.notesForQuestion(personIds, question).catch(() => []);
      const result = await analyzeImageService(frame, "general", knownFaces, "", "", question, { recentContext, personNotes });
      dispatchConnection("success");
      if (cycle !== analysisCycleRef.current || !isActiveRef.current) return;
      workingMemory.recordQuestion(question, result.description);
      setPriority(result.priority);
      setCaptionText(result.description);
      setAnalysisState("success");
      speechStartedAtRef.current = Date.now();
      speak(result.description, result.priority > 7 ? 10 : 6, { onEnd: onSpeechEnd });
    } catch (error) {
      dispatchConnection("failure");
      if (cycle !== analysisCycleRef.current || !isActiveRef.current) return;
      console.error("[Ask] Question failed:", error);
      workingMemory.recordQuestion(question, null);
      setAnalysisState("error");
      setCaptionText("Couldn't get an answer");
      speak("Sorry, I couldn't get an answer. Please try again.", 6, {});
    } finally {
      if (cycle === analysisCycleRef.current) {
        isAnalyzingRef.current = false;
        analysisStartedAtRef.current = 0;
      }
    }
  }, [speak, lastMatches, onSpeechEnd, workingMemory, people]);
  askQuestionRef.current = askQuestion;

  const handleCapture = useCallback(async (base64: string): Promise<void> => {
    if (isAnalyzingRef.current || modalOpenRef.current || !isActiveRef.current || pushToTalkHeldRef.current || transcribingRef.current) return;
    // Demo mode never sends a frame to the backend
    if (demoModeRef.current) return;
    if (isBusy()) return;
    isAnalyzingRef.current = true;
    analysisStartedAtRef.current = Date.now();
    captureCountRef.current += 1;
    const cycle = ++analysisCycleRef.current;
    const isStale = () => cycle !== analysisCycleRef.current || !isActiveRef.current || modalOpenRef.current;
    const requested = requestedCaptureRef.current;
    requestedCaptureRef.current = false;

    setAnalysisState("analyzing");
    // Set when a stranger is announced together with the narration (see below)
    let unknownPrompt = "";

    try {
      // Face detection (only for general mode). Every face in view: all recognised people go to
      // the vision AI, and strangers are counted for the announcement.
      let knownFaces: KnownFaceInfo[] = [];
      let unknownCount = 0;
      // Recognised people in view, most prominent first: id → name
      const seenPeople = new Map<string, string>();
      // Always run recognition here: the tracker's lighter detector misses small faces, so
      // "the tracker sees nobody" is not proof that nobody is there.
      if (isModelsLoaded && mode === "general") {
        const video = cameraRef.current?.getVideoElement();
        if (video && video.readyState >= 2) {
          try {
            const faceTimeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 2000));
            const matches = await Promise.race([detectAndMatchAll(video, trackedFacesRef.current.length), faceTimeout]);
            if (isStale()) return;
            if (matches) {
              knownFaces = toKnownFaces(matches, video.videoWidth);
              unknownCount = matches.filter(match => !match.known).length;
              for (const match of matches) {
                if (match.known && match.id !== undefined) seenPeople.set(match.id, match.name);
              }
            }
          } catch (faceErr) {
            console.warn("Face detection skipped:", faceErr);
          }
        }
      }
      if (isStale()) return;

      // Unknown face pause (general mode only). With recognised people also in view the prompt is
      // said before the narration instead of replacing it, and nothing is held back for it.
      if (unknownCount > 0 && mode === "general") {
        const now = Date.now();
        // Arm the pause once per unknown-face appearance. Re-arming on expiry (the old behaviour)
        // meant the scene was never described while an unregistered face stayed in frame.
        // The pause is reset to 0 once no unknown face is seen (below) or after a registration.
        // Infinity = the prompt is being spoken. The answer window starts once it ends (its onEnd),
        // or here if that callback was dropped because the speech was cut off.
        const startAnswerWindow = () => {
          if (unknownFacePauseUntilRef.current !== Infinity) return;
          unknownFacePauseUntilRef.current = Date.now() + UNKNOWN_FACE_PAUSE_MS;
          forceRestartVoice();
        };
        if (unknownFacePauseUntilRef.current === 0) {
          unknownFacePauseUntilRef.current = Infinity;
          // The prompt itself says "neuro remember"; keep the command listener from hearing it
          pauseVoiceCommand();
          if (knownFaces.length > 0) {
            console.log("[Loop] Unknown face next to known people — announcing it before the narration");
            unknownPrompt = unknownFacePrompt(unknownCount);
          } else {
            console.log("[Loop] Unknown face detected — announcing, then pausing TTS for 5s for voice registration");
            setAnalysisState("success");
            setCaptionText(unknownFaceCaption(unknownCount));
            speechStartedAtRef.current = Date.now();
            speak(unknownFacePrompt(unknownCount), 5, { onEnd: () => { startAnswerWindow(); onSpeechEnd(); } });
            return;
          }
        } else {
          startAnswerWindow();
        }

        // An explicit request (Describe, a mode switch) is answered even inside the window, and
        // so are the known people next to the stranger
        if (!requested && knownFaces.length === 0 && now < unknownFacePauseUntilRef.current) {
          setAnalysisState("success");
          setCaptionText(unknownFaceCaption(unknownCount));
          isAnalyzingRef.current = false;
          analysisStartedAtRef.current = 0;
          if (shouldAutoContinue(mode, autoDescribeRef.current)) {
            setTimeout(() => {
              if (isActiveRef.current && !isAnalyzingRef.current) {
                setCaptureRequestId(prev => prev + 1);
              }
            }, 1500);
          }
          return;
        }
      } else if (mode === "general") {
        unknownFacePauseUntilRef.current = 0;
      }

      // Each familiar face's latest memory note is spoken once per appearance, at most two people
      // per capture (the rest get theirs next time). Look them up while the vision request runs.
      const seenAt = Date.now();
      announcedPeopleRef.current.forEach((lastSeen, id) => {
        if (seenAt - lastSeen >= PERSON_ABSENCE_RESET_MS) announcedPeopleRef.current.delete(id);
      });
      const { lookup: reminderIds, refresh } = pickReminderPeople([...seenPeople.keys()], announcedPeopleRef.current);
      refresh.forEach(id => announcedPeopleRef.current.set(id, seenAt));
      const reminderLookup: Promise<{ id: string; name: string; sentence: string }[]> | null = reminderIds.length
        ? Promise.all(reminderIds.map(id => memoryRepository.latestMemory(id)
            .then(memory => (memory ? lastTimeSentence(memory.body) : ""))
            .catch(() => "")
            .then(sentence => ({ id, name: seenPeople.get(id) ?? "", sentence }))))
        : null;

      // Send image to vision API with mode + targetItem
      let result: VisionResponse;
      try {
        result = await analyzeImageService(base64, mode, knownFaces, lastDescriptionRef.current, targetItem);
        dispatchConnection("success");
      } catch (analyzeError) {
        dispatchConnection("failure");
        throw analyzeError;
      }
      const reminders = reminderLookup ? await reminderLookup : [];
      if (isStale()) {
        console.log("[Loop] Discarding result from an abandoned capture cycle");
        return;
      }
      // Nothing to remind them of: don't look again for this appearance
      reminders.forEach(({ id, sentence }) => {
        if (!sentence) announcedPeopleRef.current.set(id, Date.now());
      });
      const reminder = joinReminders(reminders, seenPeople.size > 1);

      // Unchanged-scene check. Never for an answer the user asked for; hazards and a found item
      // skip it below because they are always spoken.
      const isRepeat = (text: string) =>
        !requested && shouldSkipRepeat(lastSpokenRef.current, mode, text, Date.now());
      const rememberSpoken = (text: string) => {
        lastSpokenRef.current = { mode, text, spokenAt: Date.now() };
      };
      // Nothing new: update the caption silently and look again after a short quiet gap
      const stayQuiet = () => {
        console.log("[Loop] Scene unchanged — not repeating it");
        setAnalysisState("success");
        isAnalyzingRef.current = false;
        analysisStartedAtRef.current = 0;
        if (!shouldAutoContinue(mode, autoDescribeRef.current)) return;
        quietUntilRef.current = Date.now() + QUIET_REPEAT_DELAY_MS;
        setTimeout(() => {
          if (isActiveRef.current && !isAnalyzingRef.current && !modalOpenRef.current) {
            setCaptureRequestId(prev => prev + 1);
          }
        }, QUIET_REPEAT_DELAY_MS);
      };

      setPriority(result.priority);
      setCaptionText(result.description);
      setTextContent(result.text_content);
      lastDescriptionRef.current = result.description;
      workingMemory.recordFrame(result);

      // Handle finder mode feedback
      if (mode === "finder") {
        if (result.found) {
          setAnalysisState("success");
          playFoundPing();
          // Also vibrate on found
          if ("vibrate" in navigator) {
            try { navigator.vibrate([200, 100, 200, 100, 200]); } catch { /* vibration unsupported */ }
          }
          speechStartedAtRef.current = Date.now();
          speak(result.description, 8, { onEnd: onSpeechEnd });
        } else {
          playNotFoundThrum();
          // Short delay then next capture — no speech for not-found to keep scanning fast.
          // Finder keeps scanning even with auto-describe off (see shouldAutoContinue).
          setAnalysisState("success");
          isAnalyzingRef.current = false;
          analysisStartedAtRef.current = 0;
          if (!shouldAutoContinue(mode, autoDescribeRef.current, false)) return;
          setTimeout(() => {
            if (isActiveRef.current && !isAnalyzingRef.current) {
              setCaptureRequestId(prev => prev + 1);
            }
          }, 800);
          return;
        }
      }
      // Handle currency mode
      else if (mode === "currency") {
        if (isRepeat(result.description)) return stayQuiet();
        setAnalysisState("success");
        rememberSpoken(result.description);
        speechStartedAtRef.current = Date.now();
        speak(result.description, 5, { onEnd: onSpeechEnd });
      }
      // Handle reader mode: short context ("Looks like a menu"), then the text itself.
      // With no text, the description alone says so ("No text here, just ...").
      else if (mode === "reader") {
        const speechText = readerSpeech(result.description, result.text_content);
        // Same page, same text: compare what was read, not the varying context line
        const readKey = result.text_content.trim() || result.description;
        if (isRepeat(readKey)) return stayQuiet();
        setAnalysisState("success");
        rememberSpoken(readKey);
        speechStartedAtRef.current = Date.now();
        speak(speechText, 5, { onEnd: onSpeechEnd });
      }
      // Handle standard/general modes
      else {
        // Describe the scene first, then any text read from it. Speaking only the text would
        // drop the description (and its obstacles) whenever a sign or screen is in view.
        const speechText = result.text_content
          ? `${result.description} It says: ${result.text_content}`
          : result.description;

        if (result.priority > 7) {
          // A hazard comes first: the stranger is announced on a later capture instead
          if (unknownPrompt) {
            unknownFacePauseUntilRef.current = 0;
            forceRestartVoice();
          }
          setAnalysisState("warning");
          setHazard({ text: hazardBannerText(result.hazards, result.description), at: Date.now() });
          sosPattern();
          playHazardSound(result.priority);
          // Hazards are always spoken, even when repeated
          rememberSpoken(speechText);
          speechStartedAtRef.current = Date.now();
          speak(`Warning! ${result.description}`, 10, { onEnd: onSpeechEnd });
          // Braille the hazard name after the SOS pattern (~1.9s) — playHapticMessage calls
          // vibrate(0), which would otherwise cancel the SOS vibration immediately.
          const hazardWord = result.hazards[0] || result.description.split(" ").slice(0, 2).join(" ");
          if (brailleTimerRef.current) window.clearTimeout(brailleTimerRef.current);
          brailleTimerRef.current = window.setTimeout(() => {
            brailleTimerRef.current = null;
            if (isActiveRef.current) playHapticMessage(hazardWord);
          }, 2000);
        } else {
          // A pending memory reminder or stranger announcement is news even when the scene isn't
          if (!reminder && !unknownPrompt && isRepeat(speechText)) return stayQuiet();
          setAnalysisState("success");
          playHazardSound(result.priority);
          rememberSpoken(speechText);
          reminders.forEach(({ id, sentence }) => {
            if (sentence) announcedPeopleRef.current.set(id, Date.now());
          });
          speechStartedAtRef.current = Date.now();
          // The stranger prompt opens the "neuro remember" answer window once it has been said
          const onEnd = unknownPrompt
            ? () => {
                if (unknownFacePauseUntilRef.current === Infinity) {
                  unknownFacePauseUntilRef.current = Date.now() + UNKNOWN_FACE_PAUSE_MS;
                  forceRestartVoice();
                }
                onSpeechEnd();
              }
            : onSpeechEnd;
          speak([unknownPrompt, speechText, reminder].filter(Boolean).join(" "), 5, { onEnd });
        }
      }
    } catch (error) {
      if (isStale()) return;
      console.error("Analysis error:", error);
      // The stranger wasn't announced after all: do it on the next capture
      if (unknownPrompt) {
        unknownFacePauseUntilRef.current = 0;
        forceRestartVoice();
      }
      setAnalysisState("error");
      const errorMsg = error instanceof Error ? error.message : "Unknown error";
      setCaptionText(errorMsg);
      setTextContent("");
      speak(
        shouldAutoContinue(mode, autoDescribeRef.current) ? "Hmm, something went wrong. Retrying." : "Hmm, something went wrong. Tap Describe to try again.",
        5,
        { onEnd: onSpeechEnd },
      );
    } finally {
      // Only the current cycle owns the flags; a late, abandoned cycle must not clear them.
      if (cycle === analysisCycleRef.current) {
        isAnalyzingRef.current = false;
        analysisStartedAtRef.current = 0;
      }
    }
  }, [speak, sosPattern, playHapticMessage, playHazardSound, playFoundPing, playNotFoundThrum, mode, targetItem, onSpeechEnd, isModelsLoaded, detectAndMatchAll, isBusy, forceRestartVoice, pauseVoiceCommand, workingMemory]);

  const startStream = useCallback(() => {
    if (isAutoCapturing) return;
    setCameraEnabled(true);
    setIsAutoCapturing(true);
    isActiveRef.current = true;
    unknownFacePauseUntilRef.current = 0;

    unlockAudioForMobile();
    unlockHazardSound();

    setTimeout(() => {
      if (!isActiveRef.current) return;
      if (!autoDescribeRef.current) {
        // No trigger words here ("neuro …"): the command listener would hear them
        speak("Ready. Tap the Describe button when you want a description.", 5, {});
        return;
      }
      // Increment rather than set to 1: if the id is already 1 (a restart after the first
      // capture), setting 1 again is a no-op and the loop would wait for the watchdog.
      setCaptureRequestId(prev => prev + 1);
    }, 1500);
  }, [isAutoCapturing, unlockHazardSound, speak]);

  const stopStream = useCallback(() => {
    setIsAutoCapturing(false);
    setCameraEnabled(false); // unmount the webcam so the camera actually turns off
    isActiveRef.current = false;
    analysisCycleRef.current += 1;
    isAnalyzingRef.current = false;
    if (brailleTimerRef.current) {
      window.clearTimeout(brailleTimerRef.current);
      brailleTimerRef.current = null;
    }
    captureCountRef.current = 0;
    speechStartedAtRef.current = 0;
    analysisStartedAtRef.current = 0;
    unknownFacePauseUntilRef.current = 0;
    lastSpokenRef.current = null;
    announcedPeopleRef.current.clear();
    requestedCaptureRef.current = false;
    setAnalysisState("idle");
    setCaptionText("");
    setTextContent("");
    setPriority(0);
    setHazard(undefined);
    dispatchConnection("reset");
    stop();
    stopHaptic();
  }, [stop, stopHaptic]);
  stopStreamRef.current = stopStream;

  // Clear the pending braille timer on unmount
  useEffect(() => () => {
    isActiveRef.current = false;
    analysisCycleRef.current += 1;
    if (brailleTimerRef.current) window.clearTimeout(brailleTimerRef.current);
  }, []);

  const toggleAutoCapture = useCallback(() => {
    if (isAutoCapturing) {
      stopStream();
    } else {
      startStream();
    }
  }, [isAutoCapturing, startStream, stopStream]);

  const handleRegisterFace = async (name: string, relation: RelationType): Promise<boolean> => {
    const success = await registerCurrentFace(name, relation, { personId: linkingPerson?.id });
    if (success && linkingPerson) {
      // One enrollment per link: later Add presses register new people, not this one again.
      setLinkToPerson(false);
      setParams({}, { replace: true });
    }
    if (success) {
      speak(`Face saved as ${name}, your ${relation.toLowerCase()}`, 5, {});
    }
    return success;
  };

  const handleClearFaces = async () => {
    const cleared = await clearAllFaces();
    speak(cleared ? "All faces cleared from memory" : FACES_NOT_CLEARED, 5, {});
  };

  // Push-to-talk handlers
  const handleTouchStart = useCallback(() => {
    if (!isAutoCapturing) return;
    playListeningChime();
    // Don't let the narration talk over the mic: stop it, and abandon any in-flight capture
    // (as a mode switch does) so its result isn't spoken while the user is talking
    pushToTalkHeldRef.current = true;
    stop();
    analysisCycleRef.current += 1;
    isAnalyzingRef.current = false;
    analysisStartedAtRef.current = 0;
    // Release the always-on recognizer first — browsers allow only one active recognition session
    pauseVoiceCommand();
    startVoiceControl();
  }, [isAutoCapturing, playListeningChime, stop, pauseVoiceCommand, startVoiceControl]);

  const handleTouchEnd = useCallback(() => {
    pushToTalkHeldRef.current = false;
    stopVoiceControl();
  }, [stopVoiceControl]);

  // Get mode-specific border color class
  const getModeBorderClass = (): string => {
    if (!isAutoCapturing) return "";
    switch (commandMode) {
      case "currency": return "ring-4 ring-ios-green/70 ring-inset";
      case "finder": return "ring-4 ring-yellow-400/70 ring-inset animate-pulse";
      case "reader": return "ring-4 ring-ios-purple/70 ring-inset";
      case "standard": return "ring-4 ring-ios-blue/50 ring-inset";
      default: return "";
    }
  };

  const getStatusText = () => {
    if (isVoiceControlListening) return `Listening... "${voiceTranscript || ""}"`;
    if (analysisState === "analyzing") return "Processing...";
    if (analysisState === "warning") return "⚠ Hazard detected";
    if (analysisState === "error") return "Error — retrying";
    if (isAutoCapturing) {
      if (commandMode === "currency") return "💰 Currency Mode";
      if (commandMode === "finder") return `🔍 Searching for: ${targetItem}`;
      if (commandMode === "reader") return "📖 Read Mode";
      return autoDescribe ? "👁 Scanning" : "👁 Ready — tap Describe";
    }
    return "Touch anywhere to start";
  };

  // Demo events are spoken with the same voice as real results. A hazard interrupts anything;
  // captions never talk over other speech; a person's memory is said at most once a minute.
  const handleDemoNotice = useCallback((notice: DemoNotice) => {
    if (modalOpenRef.current || pushToTalkHeldRef.current || transcribingRef.current) return;
    if (notice.kind === "hazard") {
      demoHazardUntilRef.current = Date.now() + 4000;
      sosPattern();
      playHazardSound(10);
      speak(`Warning! ${notice.text}`, 10, {});
      return;
    }
    if (Date.now() < demoHazardUntilRef.current) return;
    if (notice.kind === "caption") {
      if (!isBusy()) speak(notice.text, 5, {});
      return;
    }
    const { face } = notice;
    const now = Date.now();
    if (!shouldSpeakMemory(demoMemorySpokenAtRef.current.get(face.id), now)) return;
    demoMemorySpokenAtRef.current.set(face.id, now);
    // No "neuro …" here: the hands-free command listener would hear its own wake word
    speak(
      face.name
        ? `${face.name}, your ${face.relation?.toLowerCase() ?? "friend"}. ${face.memory ?? ""}`
        : "Someone you don't know is in front of you.",
      6,
      {},
    );
  }, [speak, isBusy, sosPattern, playHazardSound]);
  const demo = useDemoEvents(demoActive, handleDemoNotice);

  const handleDescribeNow = () => {
    stop(); // a fresh request interrupts whatever is being said
    if (demoModeRef.current) {
      speak(demo.caption ?? DEMO_CAPTIONS[0], 5, {});
      return;
    }
    requestCapture();
  };

  const handleAddPerson = () => { setRequestedName(''); setLinkToPerson(true); setAddPersonOpen(true); stop(); };

  // One view-model for the HUD, from the demo timeline or from real data (see src/lib/hudState).
  // Each recognised person's latest note (memories are newest first)
  const latestMemoryOf = (personId: string | undefined) =>
    personId === undefined ? undefined : memories.find(memory => memory.personId === personId);
  const captionVisible = analysisState === "success" || analysisState === "warning" || analysisState === "error";
  const hud: HudState = demoActive
    ? buildHudFromDemo(demo, screen)
    : buildHudFromReal({
        trackedFaces,
        bindings: faceBindings,
        mirrored: cameraRef.current?.isMirrored() ?? false,
        matches: isModelsLoaded
          ? lastMatches.map(match => {
              const latest = match.known ? latestMemoryOf(match.id) : undefined;
              return {
                known: match.known,
                name: match.name,
                id: match.id,
                relation: match.context?.relation,
                memory: latest ? memoryExcerpt(latest.body, 160) : undefined,
                box: match.box,
                // Add saves the cached stranger, so only their tag offers it
                canEnroll: !match.known && !!lastUnknownDescriptor && match.descriptor === lastUnknownDescriptor,
              };
            })
          : [],
        screen,
        caption: captionVisible && (captionText || textContent)
          ? { text: captionText, textContent, isError: analysisState === "error" }
          : undefined,
        hazard,
        connected: isConnected(connection),
      });

  return (
    <div className={cn("min-h-screen bg-background flex flex-col relative", getModeBorderClass())}>
      {/* Live Camera Background */}
      <LiveCamera
        ref={cameraRef}
        onCapture={handleCapture}
        isAutoCapturing={isAutoCapturing}
        isAnalyzing={analysisState === "analyzing"}
        priority={priority}
        smartLoopEnabled={true}
        captureRequestId={captureRequestId}
        cameraEnabled={cameraEnabled}
        demoBackdrop={demoMode}
      />

      {/* Face recognition status: model loading/errors, voice hint, stored faces */}
      <FaceRecognitionOverlay
        isModelsLoaded={isModelsLoaded}
        isLoadingModels={isLoadingModels}
        modelLoadError={modelLoadError}
        lastMatch={lastMatch}
        hasUnknownFace={!!lastUnknownDescriptor}
        storedFacesCount={storedFacesCount}
        onAddPerson={handleAddPerson}
        onClearFaces={handleClearFaces}
        onRetryModels={retryLoadModels}
        isVisible={isAutoCapturing || isLoadingModels || !!modelLoadError}
        isVoiceListening={isVoiceListening}
        lastVoiceCommand={lastCommand}
        hidePersonCard={hud.faces.length > 0 || demoActive}
      />

      {/* What the app is doing, for screen readers (shown visually by the status pill and mode switch) */}
      <p className="sr-only" role="status" aria-live="polite">
        {getStatusText()}
      </p>

      {/* Database trouble never stops the camera: it is only reported here (and spoken once) */}
      <p
        role="status"
        className={libraryError || libraryWarning
          ? "pointer-events-none fixed left-1/2 top-2 z-50 w-max max-w-[90vw] -translate-x-1/2 rounded-lg bg-black/85 px-3 py-2 text-center text-sm text-white"
          : "sr-only"}
      >
        {libraryError
          ? `Saved people and notes could not be loaded, so faces will not be named. ${libraryError}`
          : libraryWarning}
      </p>

      {/* Push-to-Talk Overlay — full screen touch target */}
      <PushToTalkOverlay
        isListening={isVoiceControlListening}
        isTranscribing={isVoiceControlTranscribing}
        isActive={isAutoCapturing}
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
        onStartStream={toggleAutoCapture}
        transcript={voiceTranscript}
        commandMode={commandMode}
      />

      {/* Heads-up display: face tags, hazard banner, status pill, caption, control bar */}
      <HudOverlay
        hud={hud}
        screen={screen}
        active={isAutoCapturing}
        processing={analysisState === "analyzing"}
        // While auto-capturing the app speaks every result aloud, so a polite live region would make
        // TalkBack/VoiceOver read each caption a second time over the TTS. Captions are only announced
        // when the app isn't narrating; errors are always announced via the caption's alert region.
        announce={!isAutoCapturing}
        mode={mode}
        priority={priority}
        onAddPerson={handleAddPerson}
        topRight={
          <button
            onClick={(e) => {
              e.stopPropagation();
              setSettingsOpen(true);
            }}
            className="w-11 h-11 rounded-full bg-black/55 backdrop-blur-md border border-white/15 flex items-center justify-center focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
            aria-label="Settings"
          >
            <Settings className="w-5 h-5 text-white" aria-hidden="true" />
          </button>
        }
        intro={!isAutoCapturing && (
          <div className="pointer-events-auto mx-auto w-full max-w-xl rounded-2xl border border-white/15 bg-black/80 p-5 text-center">
            <p className="text-lg font-medium mb-2">{enrollmentPerson ? `Connect a face to ${enrollmentPerson.name}` : 'Live vision & familiar faces'}</p>
            <p className="text-sm text-white/70">Starting sends camera frames to the vision service and enables browser voice commands. Saved people and notes are kept in your account.</p>
            {demoMode && <p className="mt-2 text-sm text-sky-200">Demo mode is on: the people, captions and hazards are simulated and no frames are sent.</p>}
            {enrollmentPerson && <p className="mt-2 text-sm text-green-200">Have them face the camera, then choose Add to confirm and save.</p>}
            <p className="mt-2 text-xs text-white/50">Assistive prototype. Do not rely on it for navigation or hazard safety.</p>
          </div>
        )}
        controls={
          <ControlBar
            isActive={isAutoCapturing}
            onStartStop={toggleAutoCapture}
            isListening={isVoiceControlListening}
            isTranscribing={isVoiceControlTranscribing}
            onMicStart={handleTouchStart}
            onMicEnd={handleTouchEnd}
            showDescribeNow={isAutoCapturing && !autoDescribe}
            describeDisabled={false}
            onDescribeNow={handleDescribeNow}
          />
        }
      />

      {/* Haptic Braille Indicator */}
      <HapticBrailleIndicator
        isPlaying={isHapticPlaying}
        currentChar={currentChar}
        currentDots={currentDots}
      />

      {/* Settings Modal */}
      <SettingsModal
        isOpen={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        autoDescribe={autoDescribe}
        onAutoDescribeChange={(enabled) => {
          setAutoDescribe(enabled);
          writeAutoDescribe(enabled);
        }}
        demoMode={demoMode}
        onDemoModeChange={(enabled) => {
          setDemoMode(enabled);
          writeDemoMode(enabled);
        }}
      />

      {/* Add Person Modal */}
      <AddPersonModal
        isOpen={addPersonOpen}
        onClose={() => setAddPersonOpen(false)}
        onSave={handleRegisterFace}
        initialName={linkingPerson?.name ?? requestedName}
        initialRelation={linkingPerson?.relation ?? 'Acquaintance'}
        existingPerson={!!linkingPerson}
      />
    </div>
  );
};

export default Index;
