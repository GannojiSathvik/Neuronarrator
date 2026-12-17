import { useEffect, useRef, useState } from "react";
import { ArrowRight, Upload } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { previewBackup, restoreBackup } from "@/lib/memoryBackup";

export function BackupControls({ disabled }: { disabled: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<{
    text: string;
    plan: Awaited<ReturnType<typeof previewBackup>>;
  }>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [persistent, setPersistent] = useState<boolean>();
  const storage = navigator.storage;

  useEffect(() => {
    if (storage?.persisted)
      storage
        .persisted()
        .then(setPersistent)
        .catch(() => setPersistent(undefined));
  }, [storage]);

  async function readFile(file: File) {
    setBusy(true);
    setMessage("");
    setError("");
    try {
      const text = await file.text();
      setPreview({ text, plan: await previewBackup(text) });
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Unable to read this backup.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function restore() {
    if (!preview || busy) return;
    setBusy(true);
    try {
      const count = await restoreBackup(preview.text);
      setPreview(undefined);
      setMessage(
        count ? "Backup restored." : "These profiles are already saved.",
      );
    } catch {
      setError("Restore failed. Check available storage and try again.");
    } finally {
      setBusy(false);
    }
  }

  async function requestPersistence() {
    setBusy(true);
    try {
      const granted = await storage.persist();
      setPersistent(granted);
      setMessage(
        granted
          ? "Persistent storage enabled."
          : "The browser declined. Keep a backup.",
      );
    } catch {
      setMessage("Persistent storage is unavailable. Keep a backup.");
    } finally {
      setBusy(false);
    }
  }

  const count = preview?.plan.additions.length;
  const notes = preview?.plan.noteCount;
  return (
    <div className="backup-controls">
      <input
        hidden
        type="file"
        ref={input}
        accept=".json,application/json"
        aria-label="Choose a memory backup"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void readFile(file);
        }}
      />
      <button
        className="export-button"
        disabled={disabled || busy}
        onClick={() => input.current?.click()}
      >
        <Upload size={15} /> Import people &amp; notes <ArrowRight size={14} />
      </button>
      {persistent !== undefined && (
        <p>
          {persistent
            ? "Persistent browser storage"
            : "Standard browser storage"}
        </p>
      )}
      {persistent === false && storage?.persist && (
        <button
          className="persist-button"
          disabled={busy}
          onClick={requestPersistence}
        >
          Request persistent storage
        </button>
      )}
      <p role="status">{message}</p>
      {error && !preview && <p role="alert">{error}</p>}
      <Dialog
        open={!!preview}
        onOpenChange={(open) => {
          if (!open && !busy) {
            setPreview(undefined);
            setError("");
          }
        }}
      >
        <DialogContent className="memory-dialog">
          <DialogHeader>
            <DialogTitle>Review backup</DialogTitle>
            <DialogDescription>
              Add {count} {count === 1 ? "person" : "people"} and {notes}{" "}
              {notes === 1 ? "note" : "notes"}. Skip {preview?.plan.skipped}{" "}
              previously saved profiles.
            </DialogDescription>
          </DialogHeader>
          <p>
            Profiles with different notes are added separately, even when names
            match. Existing records stay intact. Face enrollment is excluded.
          </p>
          <ul className="backup-preview">
            {preview?.plan.additions.map(({ person, notes }) => (
              <li key={person.id}>
                {person.name} · {person.relation} · {notes.length}{" "}
                {notes.length === 1 ? "note" : "notes"}
              </li>
            ))}
          </ul>
          {error && <p role="alert">{error}</p>}
          <div className="dialog-actions">
            <button
              className="memory-button secondary"
              disabled={busy}
              onClick={() => {
                setPreview(undefined);
                setError("");
              }}
            >
              Cancel
            </button>
            <button
              className="memory-button primary"
              disabled={busy || disabled || !count}
              onClick={restore}
            >
              {busy ? "Restoring…" : "Restore backup"}
            </button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
