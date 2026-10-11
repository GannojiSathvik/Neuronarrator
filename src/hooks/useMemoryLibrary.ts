import { useMemo, useSyncExternalStore } from "react";
import { libraryStore } from "@/lib/libraryStore";
import { isTimelineMemory } from "@/lib/memory";

/**
 * The signed-in user's people and notes, redrawn whenever the in-memory copy changes
 * (after any add, edit or delete, and on sign-in or sign-out).
 */
export function useMemoryLibrary() {
  const snapshot = useSyncExternalStore(libraryStore.subscribe, libraryStore.getSnapshot);
  // Automatic sightings answer questions but don't clutter the timeline
  const memories = useMemo(() => snapshot.notes.filter(isTimelineMemory), [snapshot.notes]);
  return {
    people: snapshot.people,
    memories,
    loading: snapshot.status === "loading",
    /** The library could not be opened at all. */
    error: snapshot.status === "error" ? snapshot.error : "",
    /** A later save or refresh failed; what is on screen is still usable. */
    warning: snapshot.warning,
  };
}
