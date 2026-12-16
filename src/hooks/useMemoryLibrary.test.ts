import "fake-indexeddb/auto";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { db } from "@/lib/faceDatabase";
import { memoryRepository } from "@/lib/memoryRepository";
import { useMemoryLibrary, useRecentMemories } from "./useMemoryLibrary";

beforeEach(async () => {
  await db.open();
});

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  await db.delete();
});

it("loads people for camera enrollment without reading the note library", async () => {
  await memoryRepository.seedSampleStory();
  const readNotes = vi.spyOn(db.memories, "orderBy");
  const { result } = renderHook(() => useMemoryLibrary("people"));
  await waitFor(() => expect(result.current.people).toHaveLength(3));
  expect(result.current.memories).toEqual([]);
  expect(readNotes).not.toHaveBeenCalled();
});

it("shows only the latest two notes and hides them immediately on a face change", async () => {
  const first = await memoryRepository.addPerson("Arjun", "Friend");
  const second = await memoryRepository.addPerson("Meera", "Friend");
  const save = (personId: number, day: number) =>
    memoryRepository.saveMemory({
      personId,
      title: String(day),
      body: "Meeting",
      occurredAt: new Date(2020, 0, day),
      source: "note",
    });
  await save(first, 2);
  await save(first, 3);
  await save(first, 1);
  await save(second, 4);
  const { result, rerender } = renderHook((id) => useRecentMemories(id), {
    initialProps: first,
  });
  const titles = () => result.current.memories.map((note) => note.title);
  await waitFor(() => expect(titles()).toEqual(["3", "2"]));
  rerender(second);
  expect(titles()).toEqual([]);
  await waitFor(() => expect(titles()).toEqual(["4"]));
  await save(second, 5);
  await waitFor(() => expect(titles()).toEqual(["5", "4"]));
});
