import { useEffect, useState } from "react";
import Dexie, { liveQuery } from "dexie";
import { db, type FaceRecord } from "@/lib/faceDatabase";
import type { ConversationMemory } from "@/lib/memory";

export function useMemoryLibrary(scope: "all" | "people" = "all") {
  const [people, setPeople] = useState<FaceRecord[]>([]);
  const [memories, setMemories] = useState<ConversationMemory[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  useEffect(() => {
    const subscription = liveQuery(async () => {
      if (scope === "people") {
        return { people: await db.faces.orderBy("name").toArray(), memories: [] };
      }
      return db.transaction("r", db.faces, db.memories, async () => ({
        people: await db.faces.orderBy("name").toArray(),
        memories: await db.memories.orderBy("occurredAt").reverse().toArray(),
      }));
    }).subscribe({
      next: (value) => {
        setPeople(value.people);
        setMemories(value.memories);
        setError("");
        setLoading(false);
      },
      error: () => {
        setError(
          "Local storage is unavailable. Allow site storage and reload to use your memory library.",
        );
        setLoading(false);
      },
    });
    return () => subscription.unsubscribe();
  }, [scope]);
  return { people, memories, loading, error };
}

export function useRecentMemories(personId: number) {
  const [result, setResult] = useState<{
    personId: number;
    memories: ConversationMemory[];
    error: boolean;
  }>();
  useEffect(() => {
    const subscription = liveQuery(() =>
      db.memories
        .where("[personId+occurredAt]")
        .between([personId, Dexie.minKey], [personId, Dexie.maxKey])
        .reverse()
        .limit(2)
        .toArray(),
    ).subscribe({
      next: (memories) => setResult({ personId, memories, error: false }),
      error: () => setResult({ personId, memories: [], error: true }),
    });
    return () => subscription.unsubscribe();
  }, [personId]);

  // A new face can render before its subscription has delivered any notes.
  if (result?.personId !== personId) {
    return { loading: true, memories: [], error: false };
  }
  return { loading: false, memories: result.memories, error: result.error };
}
