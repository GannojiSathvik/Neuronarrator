# NeuroNarrator interview log

Start with one example you can demonstrate. Explain your own decisions, credit the AI-assisted review and describe what you personally verified. The [design notes](LOCAL_DESIGN.md) cover the full request flow.

## 17 December 2026 · Camera, playback and memory architecture

**What challenge would you explain first?**

> I stopped a scan and restarted it one second later. The old camera timer still fired half a second into the new scan. The app checked whether scanning was active, which was true again. It needed to check which scan owned the callback. We moved scheduling into one session and tested the exact restart sequence with a simulated clock.

### What the reviews changed

Matt Pocock's architecture review identified three places where understanding one behavior required reading several files. The pstack architect and arena reviews compared keeping the request counter with letting a session pull frames directly. Both candidate designs favored pulling. We chose the second design's single replaceable timer and the first design's callback identity check. The reviewers used the same model family. There was no independent cross-vendor judge.

| Problem | Design decision | Evidence |
| --- | --- | --- |
| The page and camera independently decided when to scan. | [useScanSession](../src/hooks/useScanSession.ts) owns warm-up, frame retries, cancellation and deadlines. The camera supplies one screenshot on demand. | Two tests initially saw one extra capture each. The new tests exercise the real camera module with a simulated webcam, including a provider that never resolves. |
| Commands could interrupt narration without cancelling the pending audio request. A browser speech exception left the reminder in reading mode. | Route command confirmations through the vision playback owner. [useBrowserSpeech](../src/hooks/useBrowserSpeech.ts) handles native speech events for commands, vision and reminders. | A forced exception originally escaped the page. Now the read button returns and the page reports the error. Old callbacks cannot finish a newer reminder. |
| Rendering each person's count scanned every note again. | [Group notes](../src/lib/memory.ts) once when the library changes. Count by lookup and search the selected group. Restore uses the same grouping function. | A synthetic check with 500 people and 10,000 notes returned identical counts with 10,000 person-ID reads versus 5,000,000 previously. This measured property accesses, not elapsed time. |

**System design follow-up.** For P people and N notes, computing all counts went from O(P × N) to O(P + N). Grouping uses O(N) extra references. Search still ranks the selected person's notes. The library still loads all notes into memory.

**How to verify.** Run `npm test -- src/pages/Index.test.tsx src/components/LiveCamera.test.tsx src/pages/MemoryWorkspace.test.tsx src/lib/memoryBackup.test.ts`. The pstack TDD checks cover the failures above. Blast-radius checks included browser restart, stopping after two simulated frames, backup import, search, keyboard controls and saved language preferences. Real device and network timing can differ.

## 17 December 2026 · Local control, recovery and speech

### Demo in 90 seconds

1. Run `npm run dev` and open [Memory Space](http://localhost:8080/). Choose the sample story in a fresh browser profile.
2. Select Arjun. Search for “coffee” and open the source. Try “coffee last week” to restrict the search to the previous Monday through Sunday. An empty result is valid.
3. Export the sample data. Import that same file and show the preview skipping existing profiles. A different browser profile lets you demonstrate a full restore.
4. Open [Live Vision](http://localhost:8080/vision) and choose Settings. Select a speech speed or voice language, then press Escape. Open settings again to show the saved choice. Session metrics appear under Vision performance.
5. With permission, start the camera and change tabs. Returning requires an explicit restart. A live camera demo needs device access and configured providers.

### Why did you change the backend?

> The app relied on hosted functions for vision and speech, even though its people and notes were already in IndexedDB. We reused those functions in a local Node server. That let us run a demo without reactivating a hosted project. Groq still processes images and Sarvam handles speech over the network.

The local server keeps provider secrets outside the browser bundle. The development tagging plugin, old hosted link, icon and third-party AI gateway were removed. Groq gets a second attempt only on a timeout or selected server failures. The two attempts have 6.5 and 3.5 seconds within a 12-second client timeout. Repeating an unauthorized or rate-limited call immediately would waste the budget. Check [handler](../supabase/functions/analyze-image/handler.ts) and [deadline tests](../src/services/visionDeadline.test.ts).

### What happened if the user stopped a scan?

> The UI could ignore a late response while the network call kept running. We added cancellation to the scan lifecycle. The browser aborts the request, and the local server passes a disconnect to the model request. A cycle check still protects against results that finish just before cancellation.

Stop, target change, unmount and a hidden tab are covered. Cancellation cannot recover provider work already completed. [Camera tests](../src/pages/Index.test.tsx) · [Server tests](../src/test/localApi.test.ts)

### How did you prevent repetitive speech without missing a change?

> We still analyze fresh frames. When general narration repeats exactly within 15 seconds, we skip the repeated readout. A warning or a reported hazard bypasses that rule. We tested that the same warning plays twice.

The local server separately caches up to eight successful speech responses in RAM for 30 seconds, each at most 256 KiB. The key hashes the request body, including speaker choices. The rolling limits are 90 vision calls and 20 transcription calls per minute per local server. A Finder interval of 800 ms allows 75 scheduled scans a minute before network time. These are policy choices, not measured throughput. The settings panel shows successful request latency, failures, cancellations and skipped repeats. [Request policy](../server/requestPolicy.ts)

### How do you avoid losing or mixing up people's notes?

> Two browsers can both assign person ID 1 to different people. On restore, we validate the file, show a preview, create new IDs and reconnect each note to its new owner. A database transaction rolls back the entire import if a write fails.

The backup excludes face descriptors. Different notes on two otherwise identical names create separate profiles. Exact profile matches are skipped. Imported profiles also retain the export timestamp and source ID so replaying that file preserves later edits. A browser can decline persistent storage, and clearing site data still removes local records. SQLite would suit a future shared local file but requires a host process or a browser storage adapter. [Restore implementation](../src/lib/memoryBackup.ts) · [Rollback and duplicate tests](../src/lib/memoryBackup.test.ts)

### How does contextual search work?

> We first narrow the notes to one person and the requested local calendar window. Then BM25 ranks the remaining notes by matching terms. A date-only query returns the most recent notes first. Every reminder points back to saved text.

Examples include “today”, “yesterday”, “last week”, “पिछले हफ्ते” and “గత వారం”. This is phrase matching. Hindi and Telugu voice preferences affect pronunciation where browser voices exist. They do not translate notes or voice commands. [Search tests](../src/lib/memory.test.ts) · [Keyboard and speech tests](../src/components/SettingsModal.test.tsx)

### How to verify the pstack work

The session tool history records skill reads. Git records the implementation and tests. The example below replays the same test files against both revisions. It uses the installed dependencies and a temporary directory without switching your working tree.

| Skill | Decision or experiment | Observed result |
| --- | --- | --- |
| architect | Compared switching databases with moving hosted handlers into local middleware. Compared caching frames with caching audio. | Local data keeps its original schema. Repeated camera frames still reach vision. |
| tdd | Added tests before changing capture and search. | The old revision lacked four cancellation signals, spoke twice and returned an out-of-week note. Six tests failed and 13 passed. All 19 passed after the change. |
| blast-radius | Tested the effect beyond the UI with a disconnected request, an expired cache entry and a failed note write. | The provider signal aborted, expired speech needed a fresh call and a failed note write left zero imported people. |

```sh
review_dir=$(mktemp -d)
git archive a8dfdce | tar -x -C "$review_dir"
ln -s "$PWD/node_modules" "$review_dir/node_modules"
git show fb97435:src/pages/Index.test.tsx > "$review_dir/src/pages/Index.test.tsx"
git show fb97435:src/lib/memory.test.ts > "$review_dir/src/lib/memory.test.ts"
(cd "$review_dir" && node_modules/.bin/vitest run src/pages/Index.test.tsx src/lib/memory.test.ts)
git archive fb97435 | tar -x -C "$review_dir"
(cd "$review_dir" && node_modules/.bin/vitest run src/pages/Index.test.tsx src/lib/memory.test.ts)
npm test -- src/test/localApi.test.ts src/lib/memoryBackup.test.ts
```

Chrome at 390 × 844 verified an import, reload, date search, duplicate preview, settings, Escape and saved Hindi preference using fictional data. The tests simulate provider failures. Physical microphone, camera, haptics, screen reader and device voice quality still need real-device checks.

**Final verification.** The transport test caught a missing `throwIfAborted()` method in the test browser. Checking the signal's `aborted` flag also handles a response delivered just after cancellation. All 99 tests passed. The live local routes returned HTTP 200 for Groq Finder, Sarvam synthesis and transcription using a synthetic red circle and generated speech. This run took 0.92, 1.63 and 0.34 seconds respectively.

## 16 December 2026 · First review

| Git checkpoint | Challenge | What changed and how we checked |
| --- | --- | --- |
| 37b61dc | Model replies omitted the Finder boolean or returned malformed text. | The parser accepts explicit true or false values and rejects unreliable answers. A synthetic red circle matched and a blue square query missed. |
| 37b61dc | The configured vision models were unavailable. | Checked the account model list and switched to Groq Qwen 3.8 27B. Sarvam generated audio and transcribed it back. The sample calls took 0.87 and 1.14 seconds for vision, 1.22 seconds for synthesis and 0.28 seconds for transcription. These are single observations. |
| 37b61dc | The camera loaded every conversation just to show two notes. | An indexed person-and-date query loads two recent notes. Switching people immediately hides the previous person's notes. |
| a8dfdce | A truncated smoke warning fell from priority 9 to 5. | Reject damaged structured output with HTTP 502. A complete warning retains priority 9. |
| a8dfdce | Switching Finder targets waited for the five-second watchdog. | A real camera-module test with a simulated webcam exposed a missed frame. Completion now rechecks the latest request. |
| a8dfdce | Searching for केला also returned काला. | Preserving Unicode vowel marks separates the two words. |

**A useful interview follow-up** — Why did the original tests pass? The page test mocked the camera and checked only that a new capture was requested. The integration test let the real camera module decide whether the request actually ran. That exposed the delay.

## Maintaining this log

Use `git log --oneline -- docs/INTERVIEW_LOG.md` to find each later checkpoint. For each change, add the original symptom, decision, test evidence, remaining limitation and a short interview answer. Use fictional examples.
