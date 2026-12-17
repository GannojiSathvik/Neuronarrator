export interface ConversationMemory {
  id?: number;
  personId: number;
  title: string;
  body: string;
  occurredAt: Date;
  createdAt: Date;
  source: "note" | "dictation" | "sample";
}

export interface MemoryHit {
  memory: ConversationMemory;
  score: number;
  matchedTerms: string[];
}

const STOP_WORDS = new Set(
  "a an and are as at be did do does for from had has have how i in is it me my of on or our that the their them there these they this to was we were what when where which who with you your about last discussed talk talked conversation remember".split(
    " ",
  ),
);

/** Unicode word tokens, deliberately conservative: this is lexical retrieval, not embeddings. */
export function tokenize(text: string): string[] {
  const normalized = text.toLocaleLowerCase().normalize("NFC");
  return (normalized.match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu) ?? []).filter(
    (word) => !STOP_WORDS.has(word),
  );
}

// Calendar windows use local midnight, including days with a clock change.
function dateFilter(query: string, now: Date) {
  const daysSinceMonday = (now.getDay() + 6) % 7;
  const ranges = [
    { pattern: /\blast week\b|पिछले हफ्ते|గత వారం/iu, days: 7, offset: -7 - daysSinceMonday },
    { pattern: /\byesterday\b|నిన్న/iu, days: 1, offset: -1 },
    { pattern: /\btoday\b|आज|ఈ రోజు/iu, days: 1, offset: 0 },
  ];
  for (const { pattern, days, offset } of ranges) {
    const match = pattern.exec(query);
    if (!match) continue;
    const before = query.slice(0, match.index);
    const after = query.slice(match.index + match[0].length);
    if (/[\p{L}\p{M}\p{N}]$/u.test(before) || /^[\p{L}\p{M}\p{N}]/u.test(after)) continue;
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
    const end = new Date(start);
    end.setDate(start.getDate() + days);
    return { start, end, topic: query.replace(pattern, " ").replace(/\bdiscuss\b/gi, " ") };
  }
}

export function groupNotes(notes: ConversationMemory[]) {
  const groups = new Map<number, ConversationMemory[]>();
  for (const note of notes) {
    const { personId } = note;
    const group = groups.get(personId);
    if (group) group.push(note);
    else groups.set(personId, [note]);
  }
  return groups;
}

/** BM25 over one person's notes. Scope BEFORE ranking to prevent cross-person recall. */
export function searchMemories(
  memories: ConversationMemory[],
  personId: number,
  query: string,
  now = new Date(),
): MemoryHit[] {
  const window = dateFilter(query, now);
  const scoped = memories.filter((memory) => memory.personId === personId &&
    (!window || (memory.occurredAt >= window.start && memory.occurredAt < window.end)));
  const terms = [...new Set(tokenize(window?.topic ?? query))];
  const newestFirst = (a: MemoryHit, b: MemoryHit) =>
    b.memory.occurredAt.getTime() - a.memory.occurredAt.getTime() ||
    (b.memory.id ?? 0) - (a.memory.id ?? 0);
  if (!query.trim() || (window && !terms.length))
    return scoped
      .map((memory) => ({ memory, score: 0, matchedTerms: [] }))
      .sort(newestFirst);
  if (!terms.length || !scoped.length) return [];

  const documents = scoped.map((memory) =>
    tokenize(`${memory.title} ${memory.body}`),
  );
  const averageLength =
    documents.reduce((total, words) => total + words.length, 0) /
      documents.length || 1;
  const frequencies = terms.map(
    (term) => documents.filter((words) => words.includes(term)).length,
  );
  return scoped
    .map((memory, index) => {
      const words = documents[index];
      const counts = new Map<string, number>();
      words.forEach((word) => counts.set(word, (counts.get(word) ?? 0) + 1));
      let score = 0;
      const matchedTerms: string[] = [];
      terms.forEach((term, termIndex) => {
        const count = counts.get(term) ?? 0;
        if (!count) return;
        matchedTerms.push(term);
        const idf = Math.log(
          1 +
            (scoped.length - frequencies[termIndex] + 0.5) /
              (frequencies[termIndex] + 0.5),
        );
        score +=
          (idf * (count * 2.2)) /
          (count + 1.2 * (0.25 + (0.75 * words.length) / averageLength));
      });
      return { memory, score, matchedTerms };
    })
    .filter((hit) => hit.score > 0)
    .sort((a, b) => b.score - a.score || newestFirst(a, b));
}

/** Extract original text so a reminder never invents a personal fact. */
export function memoryExcerpt(body: string, limit = 220): string {
  const text = body.replace(/\s+/g, " ").trim();
  if (text.length <= limit) return text;
  const boundary = text.lastIndexOf(" ", limit);
  return `${text.slice(0, boundary > 0 ? boundary : limit)}…`;
}

export function validateMemory(
  input: Pick<ConversationMemory, "title" | "body" | "occurredAt">,
): void {
  if (!input.title.trim() || input.title.trim().length > 100)
    throw new Error("Use a title between 1 and 100 characters.");
  if (!input.body.trim() || input.body.trim().length > 6000)
    throw new Error("Use a note between 1 and 6,000 characters.");
  if (
    !Number.isFinite(input.occurredAt.getTime()) ||
    input.occurredAt.getTime() > Date.now() + 60_000
  ) {
    throw new Error(
      "Choose a valid conversation date that is not in the future.",
    );
  }
}
