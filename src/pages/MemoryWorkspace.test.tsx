import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import MemoryWorkspace from "./MemoryWorkspace";

vi.mock("@/hooks/useMemoryLibrary", () => ({
  useMemoryLibrary: () => ({
    people: [{ id: 1, name: "Anu", relation: "Friend" }],
    memories: ["Coffee", "Garden"].map((title, index) => ({
      id: index + 1,
      personId: 1,
      title,
      body: title,
      occurredAt: new Date(2025, 1, index + 1),
      source: "note",
    })),
  }),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function mount() {
  render(<MemoryRouter><MemoryWorkspace /></MemoryRouter>);
}

it("cancels an outdated reminder and ignores its late cancellation event", () => {
  const speak = vi.fn();
  const cancel = vi.fn();
  vi.stubGlobal("speechSynthesis", { speak, cancel });
  vi.stubGlobal("SpeechSynthesisUtterance", class {
    constructor(public text: string) {}
  });
  mount();
  fireEvent.click(screen.getByLabelText("Read reminder aloud"));
  const first = speak.mock.calls[0][0];
  expect(first.text).toContain("Garden");
  cancel.mockClear();
  fireEvent.change(screen.getByLabelText("Search memories with Anu"), {
    target: { value: "coffee" },
  });
  expect(cancel).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByLabelText("Read reminder aloud"));
  expect(speak.mock.calls[1][0].text).toContain("Coffee");
  first.onerror();
  expect(screen.getByLabelText("Stop reading reminder")).toBeInTheDocument();
  expect(screen.queryByText(/Read-aloud could not finish/)).toBeNull();
});

it("moves keyboard focus from the reminder to its source note", () => {
  mount();
  const note = screen.getByRole("article", { name: "Garden" });
  note.scrollIntoView = vi.fn();
  fireEvent.click(screen.getByLabelText("Go to saved note: Garden"));
  expect(note).toHaveFocus();
});

it("recovers if the browser rejects a readout synchronously", () => {
  vi.stubGlobal("speechSynthesis", {
    speak: () => { throw new Error("Audio unavailable"); },
    cancel: vi.fn(),
  });
  vi.stubGlobal("SpeechSynthesisUtterance", class {});
  mount();
  fireEvent.click(screen.getByLabelText("Read reminder aloud"));
  expect(screen.getByText(/Read-aloud could not finish/)).toBeInTheDocument();
  expect(screen.getByLabelText("Read reminder aloud")).toBeInTheDocument();
});
