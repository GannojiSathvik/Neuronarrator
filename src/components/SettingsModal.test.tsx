import { cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SettingsModal } from "./SettingsModal";
import { useNeuroVoice } from "@/hooks/useNeuroVoice";

vi.mock("@/services/functions", () => ({ functions: { invoke: vi.fn() } }));

beforeEach(() => {
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("provides keyboard help, focuses the dialog and closes with Escape", async () => {
  const onClose = vi.fn();
  render(<SettingsModal isOpen onClose={onClose} />);
  const dialog = screen.getByRole("dialog", { name: /live vision/i });
  expect(dialog).toHaveTextContent("Space");
  await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(onClose).toHaveBeenCalledOnce();
});

it("persists browser language and rate and applies them on the next narration", async () => {
  const speak = vi.fn();
  vi.stubGlobal("speechSynthesis", { speak, cancel: vi.fn() });
  vi.stubGlobal("SpeechSynthesisUtterance", class {
    constructor(public text: string) {}
  });
  const settings = <SettingsModal isOpen onClose={vi.fn()} />;
  const modal = render(settings);
  fireEvent.change(screen.getByLabelText("Voice language"), { target: { value: "te-IN" } });
  fireEvent.change(screen.getByLabelText("Speech speed"), { target: { value: "0.75" } });
  modal.unmount();
  render(settings);
  expect(screen.getByLabelText("Voice language")).toHaveValue("te-IN");
  const { result } = renderHook(useNeuroVoice);
  await result.current.speak("నమస్కారం");
  expect(speak).toHaveBeenCalledWith(expect.objectContaining({
    text: "నమస్కారం", lang: "te-IN", rate: 0.75,
  }));
});
