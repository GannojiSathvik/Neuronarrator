import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { Camera, Mic, Square, Loader2, ShieldCheck } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  faceDB,
  RELATION_OPTIONS,
  type FaceRecord,
  type RelationType,
} from "@/lib/faceDatabase";
import {
  cameraErrorMessage,
  duplicateFaceMessage,
  FACE_MESSAGES,
} from "@/lib/faceCapture";
import { findMatchingPerson } from "@/lib/faceIdentity";
import type { ConversationMemory } from "@/lib/memory";
import { memoryRepository } from "@/lib/memoryRepository";
import { useMemoryDictation } from "@/hooks/useMemoryDictation";

const localDateTime = (date: Date) =>
  new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 16);

export function PersonEditor({
  onClose,
  onSaved,
}: {
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const [name, setName] = useState("");
  const [relation, setRelation] = useState<RelationType>("Friend");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // Optional face photo. Only the 128-number descriptor is kept, never the picture.
  const [camera, setCamera] = useState<"off" | "starting" | "on">("off");
  const [capturing, setCapturing] = useState(false);
  const [descriptor, setDescriptor] = useState<Float32Array | null>(null);
  const [faceNote, setFaceNote] = useState<{ tone: "status" | "alert"; text: string } | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const mountedRef = useRef(true);

  const stopCamera = useCallback(() => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      stopCamera();
    };
  }, [stopCamera]);

  // The <video> only exists once the camera is on, so the stream is attached after that render.
  useEffect(() => {
    const video = videoRef.current;
    if (camera !== "on" || !video || !streamRef.current) return;
    video.srcObject = streamRef.current;
    Promise.resolve(video.play()).catch(() => {});
  }, [camera]);

  // Starts only from the button: a click is the person's go-ahead to open the camera.
  const startCamera = async () => {
    if (camera !== "off") return;
    if (!navigator.mediaDevices?.getUserMedia) {
      setFaceNote({ tone: "alert", text: FACE_MESSAGES.unsupported });
      return;
    }
    setDescriptor(null);
    setFaceNote(null);
    setCamera("starting");
    // Start the model download now so it is usually ready by the time the photo is taken.
    import("@/lib/faceModels").then((models) => models.loadFaceModels()).catch(() => {});
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user" },
        audio: false,
      });
      if (!mountedRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = stream;
      setCamera("on");
    } catch (err) {
      if (!mountedRef.current) return;
      setCamera("off");
      setFaceNote({ tone: "alert", text: cameraErrorMessage(err) });
    }
  };

  const takePhoto = async () => {
    const video = videoRef.current;
    if (capturing || camera !== "on" || !video) return;
    if (video.readyState < 2 || !video.videoWidth) {
      setFaceNote({ tone: "alert", text: FACE_MESSAGES.notReady });
      return;
    }
    setCapturing(true);
    setFaceNote({ tone: "status", text: FACE_MESSAGES.modelsLoading });
    try {
      const models = await import("@/lib/faceModels");
      try {
        await models.loadFaceModels();
      } catch {
        if (mountedRef.current) setFaceNote({ tone: "alert", text: FACE_MESSAGES.modelsFailed });
        return;
      }
      const result = await models.describeSingleFace(video, 3);
      if (!mountedRef.current) return;
      if (result.status !== "ok") {
        setFaceNote({ tone: "alert", text: FACE_MESSAGES[result.status] });
        return;
      }
      const existing = findMatchingPerson(result.descriptor, await faceDB.getAllFaces());
      if (!mountedRef.current) return;
      if (existing) {
        setFaceNote({ tone: "alert", text: duplicateFaceMessage(existing.name) });
        return;
      }
      setDescriptor(result.descriptor);
      stopCamera();
      setCamera("off");
      setFaceNote({ tone: "status", text: FACE_MESSAGES.captured });
    } catch (err) {
      console.error("[Face] Photo capture failed:", err);
      if (mountedRef.current) setFaceNote({ tone: "alert", text: FACE_MESSAGES.failed });
    } finally {
      if (mountedRef.current) setCapturing(false);
    }
  };

  const turnOffCamera = () => {
    stopCamera();
    setCamera("off");
    setFaceNote(null);
  };

  const close = () => {
    if (busy) return;
    stopCamera();
    onClose();
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || capturing) return;
    setBusy(true);
    try {
      onSaved(await memoryRepository.addPerson(name, relation, descriptor ?? undefined));
      stopCamera();
      onClose();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not save this person.",
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent className="memory-dialog">
        <DialogHeader>
          <DialogTitle>A familiar person</DialogTitle>
          <DialogDescription>
            Add someone whose conversations you want to remember.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="memory-form">
          <label htmlFor="person-name">
            Name
            <input
              id="person-name"
              autoFocus
              required
              maxLength={80}
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="e.g. Arjun Mehta"
            />
          </label>
          <label htmlFor="person-relation">
            Relationship
            <select
              id="person-relation"
              value={relation}
              onChange={(event) =>
                setRelation(event.target.value as RelationType)
              }
            >
              {RELATION_OPTIONS.map((option) => (
                <option key={option}>{option}</option>
              ))}
            </select>
          </label>
          <div className="dictation-box face-capture">
            <div className="dictation-heading">
              <Camera size={17} />
              <strong>Their face</strong>
              <span>{descriptor ? "Face captured" : "Optional"}</span>
            </div>
            <p>
              Take a photo so the camera can recognise this person later. Ask
              their permission first. Only a numeric face signature is saved on
              this device; the photo itself is never stored.
            </p>
            {camera === "on" && (
              <video
                ref={videoRef}
                className="face-capture-video"
                aria-label="Camera preview for this person's face"
                autoPlay
                playsInline
                muted
              />
            )}
            <div className="face-capture-actions">
              {camera === "on" ? (
                <>
                  <button
                    type="button"
                    className="memory-button primary"
                    onClick={takePhoto}
                    disabled={capturing || busy}
                  >
                    {capturing ? (
                      <Loader2 className="spin" size={16} />
                    ) : (
                      <Camera size={15} />
                    )}
                    Take photo
                  </button>
                  <button
                    type="button"
                    className="memory-button secondary"
                    onClick={turnOffCamera}
                    disabled={capturing}
                  >
                    Turn off camera
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="memory-button secondary"
                  onClick={startCamera}
                  disabled={camera === "starting" || busy}
                >
                  {camera === "starting" ? (
                    <Loader2 className="spin" size={16} />
                  ) : (
                    <Camera size={15} />
                  )}
                  {descriptor ? "Retake photo" : "Turn on camera"}
                </button>
              )}
            </div>
            {/* Always mounted so screen readers announce each change */}
            <p
              role={faceNote?.tone === "alert" ? "alert" : "status"}
              className={faceNote?.tone === "alert" ? "form-error" : "form-hint"}
            >
              {faceNote?.text ??
                (camera === "starting" ? "Starting the camera…" : "")}
            </p>
          </div>
          {error && (
            <p role="alert" className="form-error">
              {error}
            </p>
          )}
          <div className="dialog-actions">
            <button
              type="button"
              className="memory-button secondary"
              onClick={close}
              disabled={busy}
            >
              Cancel
            </button>
            <button
              className="memory-button primary"
              disabled={busy || capturing || !name.trim()}
            >
              {busy ? <Loader2 className="spin" size={16} /> : null}
              {descriptor ? "Add person with face" : "Add person"}
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function MemoryEditor({
  person,
  memory,
  onClose,
}: {
  person: FaceRecord;
  memory?: ConversationMemory;
  onClose: () => void;
}) {
  const [title, setTitle] = useState(memory?.title ?? "");
  const [body, setBody] = useState(memory?.body ?? "");
  const [date, setDate] = useState(
    localDateTime(memory?.occurredAt ?? new Date()),
  );
  const [consent, setConsent] = useState(false);
  const [usedDictation, setUsedDictation] = useState(
    memory?.source === "dictation",
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const dictation = useMemoryDictation((text) => {
    setUsedDictation(true);
    setBody((previous) => `${previous}${previous ? " " : ""}${text}`);
  });
  const close = () => {
    if (!busy) {
      dictation.cancel();
      onClose();
    }
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || dictation.listening) return;
    setBusy(true);
    try {
      await memoryRepository.saveMemory(
        {
          personId: person.id!,
          title,
          body,
          occurredAt: new Date(date),
          // An edited sample note stays a sample unless its text changed, so "Remove sample
          // story" still removes it instead of keeping a fictional person as a real one.
          source: usedDictation
            ? "dictation"
            : memory?.source === "sample" && body.trim() === memory.body
              ? "sample"
              : "note",
        },
        memory?.id,
      );
      dictation.cancel();
      onClose();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not save this memory.",
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent className="memory-dialog memory-editor-dialog">
        <DialogHeader>
          <DialogTitle>
            {memory ? "Edit this memory" : "Keep a little moment"}
          </DialogTitle>
          <DialogDescription>
            A conversation with {person.name}. Review your words before saving.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="memory-form">
          <label htmlFor="memory-title">
            A short title
            <input
              id="memory-title"
              required
              maxLength={100}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="e.g. Coffee and weekend plans"
            />
          </label>
          <label htmlFor="memory-date">
            When did you talk?
            <input
              type="datetime-local"
              id="memory-date"
              required
              value={date}
              max={localDateTime(new Date())}
              onChange={(event) => setDate(event.target.value)}
            />
          </label>
          <label htmlFor="memory-body">
            What would you like to remember?
            <textarea
              id="memory-body"
              required
              rows={5}
              maxLength={6000}
              value={body}
              onChange={(event) => setBody(event.target.value)}
              placeholder="What you talked about, a shared plan, or something to ask next time…"
            />
          </label>
          <span className="character-count">
            {body.length.toLocaleString()} / 6,000
          </span>
          <div className="dictation-box">
            <div className="dictation-heading">
              <Mic size={17} />
              <strong>Prefer to say it?</strong>
              <span>Optional</span>
            </div>
            <p>
              Browser dictation may send audio to your browser’s speech
              provider. NeuroNarrator saves only the text you review, with no
              speaker identification.
            </p>
            {dictation.supported ? (
              <>
                <label className="consent-label">
                  <input
                    type="checkbox"
                    checked={consent}
                    disabled={dictation.listening}
                    onChange={(event) => setConsent(event.target.checked)}
                  />
                  Everyone involved agrees to transcription.
                </label>
                <button
                  type="button"
                  className="memory-button secondary"
                  disabled={!consent || busy}
                  onClick={
                    dictation.listening ? dictation.stop : dictation.start
                  }
                >
                  {dictation.listening ? (
                    <Square size={14} />
                  ) : (
                    <Mic size={15} />
                  )}
                  {dictation.listening ? "Stop dictation" : "Start dictation"}
                </button>
                <p role="status" className="dictation-status">
                  {dictation.listening
                    ? dictation.interim || "Listening… stops after one minute."
                    : dictation.error}
                </p>
              </>
            ) : (
              <p className="form-hint">
                Dictation is not supported in this browser. You can type your
                note above.
              </p>
            )}
          </div>
          {error && (
            <p role="alert" className="form-error">
              {error}
            </p>
          )}
          <div className="dialog-actions">
            <span>
              <ShieldCheck size={14} />
              Saved to your account
            </span>
            <button
              type="button"
              className="memory-button secondary"
              onClick={close}
              disabled={busy}
            >
              Cancel
            </button>
            <button
              className="memory-button primary"
              disabled={
                busy || dictation.listening || !title.trim() || !body.trim()
              }
            >
              {busy && <Loader2 className="spin" size={16} />}Save memory
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
