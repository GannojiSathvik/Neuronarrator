# NeuroNarrator local design review

## What happens when I use the app?

Memory Space at `/` saves people, conversation notes and optional face descriptors in the browser. Live Vision at `/vision` captures individual frames. In general mode it can match familiar faces locally and add their names and relationships to the vision request. Conversation notes stay in the browser. The camera frame itself can contain faces.

[The scan session](../src/hooks/useScanSession.ts) requests a frame from LiveCamera after warm-up. Each turn owns its cancellation signal. A turn can schedule another capture or wait for speech to finish. Changing the target, pausing for a dialog or stopping the camera clears pending work. A 15-second analysis deadline and a 12-second speech deadline recover stalled turns.

The client selects a transport at startup. With `npm run dev:local`, Vite routes requests through [local middleware](../server/localApi.ts). Hosted builds send them to Supabase Edge Functions. Both call the same handlers, so a parser change applies to both paths after deployment.

| Action | Processing | Failure behavior |
| --- | --- | --- |
| Describe a frame or find keys | Groq Qwen 3.8 27B, with one bounded retry for timeouts and transient server failures | Without a local Groq key, the camera supports local face recognition. Invalid Finder answers trigger the retry path. |
| Speak a vision result | Sarvam Bulbul v3 with Indian English settings | Browser speech when available |
| Dictate a person's name in the enrollment form | Sarvam Saarika v2.5 | Manual entry |
| Say a hands-free command | Browser speech recognition | Depends on browser support and microphone access |
| Read a saved reminder | Browser speech synthesis | Text stays visible |

Face matching requires model files downloaded from an external host. Browser speech services can also depend on network access. Local mode removes the Supabase dependency for development. External AI calls still use provider accounts.

## Why keep IndexedDB?

A person can have many notes. The [schema](../src/lib/faceDatabase.ts) keeps one person record and separate notes linked by personId. An index orders notes by person and time. When the camera recognizes a person, [the query](../src/hooks/useMemoryLibrary.ts) reads the latest two notes for that person. Switching faces hides the old results immediately. The main library loads the full list for browsing and groups it once per update for counts and person-scoped search.

MongoDB could also store these records. It would require running a separate service and exposing an API for browser access. The current single-browser use case already supports structured records, binary descriptors, indexes and transactions. A change in data ownership would justify revisiting the decision.

| Requirement | Design choice |
| --- | --- |
| One browser, no database server | Current IndexedDB design |
| Durable file shared across browsers on one computer | Consider SQLite behind a local API with explicit import and backup |
| Access from multiple devices | Add account ownership, authenticated sync and conflict handling |

Site data belongs to a browser profile and origin. Clearing it can remove all saved records. Moving from a hosted URL to localhost creates a separate library. Existing records require an explicit transfer.

## What the pstack review changed

- **How** traced the camera, memory and speech paths. This identified the hosted functions as the dependency behind the activation problem.
- **Architect** compared replacing storage with changing where the handlers run. Sharing handlers keeps the local and hosted response formats aligned.
- **Blast radius** checked every caller of the functions client. All three resolved to local routes. Live checks used a synthetic image for Finder and synthesized audio for Sarvam transcription. Device testing remains open.
- **Interrogate** reproduced two invalid Finder outcomes. An absent field became a miss and a malformed value became a match. [Regression tests](../src/services/parseVisionResult.test.ts) now cover both.

## Regression checks from the project review

| Reproduction | Verified behavior after the fix |
| --- | --- |
| Remove the closing brace from a priority 9 smoke alert | The handler returns HTTP 502 for retry. A complete alert keeps priority 9. |
| Simulate a provider timeout | The retry starts at 6.5 seconds and has up to 3.5 seconds. The client waits 12 seconds. |
| Switch from keys to wallet while processing the first frame | The latest request runs when the earlier frame finishes. Stopping the camera discards queued work. |
| Search for केला with a newer note containing काला | Search preserves vowel marks and returns only the requested word. |

## Next improvements in priority order

1. **Verify a real voice loop.** With provider keys configured, run one Finder match, one miss and one recorded name. Record the time from capture to validated result and from result to first audio. Separate provider errors from browser permission errors. Keep raw images and names out of measurements.
2. **Measure cancellation.** Check how much provider time a cancelled request consumes under real network conditions.
3. **Practice recovery.** Restore a backup in a second browser profile, compare its note counts and verify the user can re-enroll a face. Backups deliberately exclude face descriptors.
4. **Test accessibility on a device.** Navigate from a reminder to its source with a screen reader, switch people during speech and verify that stopping the camera releases the device. Browser speech and keyboard focus currently have automated coverage with simulated speech.
5. **Measure startup cost.** The production build reports a Live Vision bundle over 1 MB before compression. Profile model loading and time to first usable frame before deciding where to split it.

## Interview practice

**Why integrate two AI providers?** Groq analyzes images. Sarvam converts text to speech and recorded names to text. Separating those operations lets the app show a caption and use browser speech if synthesized audio fails. Explain the end-to-end delay using measurements from the first exercise.

**Why validate the result twice?** The backend sees the raw model output. Only that layer can distinguish an omitted Finder field from an explicit false before conversion. The browser checks the response shape before it decides which sound to play.

**What did the review prove?** It verified the local request path, scoped database reads and handling of malformed responses. A claim about live speed or accuracy needs observations from real requests.
