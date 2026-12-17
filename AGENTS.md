# Git workflow

After a successful change, run the relevant tests, type checks, lint and build. Commit the verified project changes locally, excluding credentials and unrelated files. Push only when requested.

For implementation and review work, use the applicable installed pstack skills. Name each skill when starting and record its concrete evidence in docs/INTERVIEW_LOG.md. Update the log with each meaningful change, the challenge, alternatives, fix, verification command, limitations and a concise interview answer. Keep a failed reproduction when available. Never include keys or personal records.

# NeuroNarrator chat shortcut

For messages beginning with the standalone command `/pstack`, use the menu below. Treat it as a chat message, never a shell command.

- No arguments — show categories with two examples each and the sample commands below.
- `/pstack all` — list every skill by category.
- `/pstack learn`, another category, a name alone or a search phrase — explain matching skills with project examples.
- `/pstack where` — inspect the current project and recommend skills by file and goal.
- A skill name followed by a task — read and follow the selected installed pstack skill for that task. Use the pstack version where names overlap. Explain any unavailable capabilities.

Browsing alone never starts workflows or edits files. Check the installed descriptions when needed. To refresh the inventory filter the skills map in ~/.agents/.skill-lock.json by skillPath starting with pstack/skills/ and verify ~/.agents/skills/<name>/SKILL.md.

## Examples

- `/pstack how analyzeImage` traces src/services/vision.ts to the Supabase analyze-image function.
- `/pstack blast-radius changing VisionResponse` checks affected callers.
- `/pstack tdd test image analysis errors` starts with src/services/vision.test.ts.

## Menu

- **Learn** — teach, how, why, bro, reframe, in-your-own-words
- **Design** — architect, sharpen, figure-it-out, make-bot-ui, typescript-best-practices
- **Review** — blast-radius, interrogate, correct, benchmark-checklist, no-comments, no-prose
- **Test** — tdd, statechart, create-verification-skill, maintain-verification-skill, create-formal-verification-skill, maintain-formal-verification-skill
- **Workflow** — arena, swarm, show-me-your-work, recall, reflect, ketchup, ketchup-video, automate-me
- **Writing** — technical-writing, unslop
- **Setup** — poteto-help, poteto-mode, setup-pstack
- **Principles** — principle-attack-the-premise, principle-boundary-discipline, principle-build-the-lever, principle-encode-lessons-in-structure, principle-exhaust-the-design-space, principle-experience-first, principle-explain-the-number, principle-fix-root-causes, principle-foundational-thinking, principle-guard-the-context-window, principle-laziness-protocol, principle-make-operations-idempotent, principle-migrate-callers-then-delete-legacy-apis, principle-minimize-reader-load, principle-model-the-domain, principle-never-block-on-the-human, principle-outcome-oriented-execution, principle-prove-it-works, principle-redesign-from-first-principles, principle-separate-before-serializing-shared-state, principle-sequence-verifiable-units, principle-subtract-before-you-add, principle-test-behavior-not-implementation, principle-type-system-discipline
