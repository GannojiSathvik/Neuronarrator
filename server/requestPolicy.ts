import { createHash } from "node:crypto";

// One local server serves a single device. Keep a rolling minute per route.
export function perMinute(limit: number) {
  const times: number[] = [];
  return () => {
    const now = performance.now();
    while (times.length && times[0] <= now - 60_000) times.shift();
    if (times.length >= limit) return false;
    times.push(now);
    return true;
  };
}

// Only successful speech synthesis responses enter this process-local cache.
export class SpeechCache {
  private entries = new Map<string, { audio: string; timer: NodeJS.Timeout }>();

  key(body: string) {
    return createHash("sha256").update(body).digest("hex");
  }

  get(key: string) {
    return this.entries.get(key)?.audio;
  }

  put(key: string, audio: string) {
    if (Buffer.byteLength(audio) > 256 * 1024) return;
    if (this.entries.has(key)) return;
    if (this.entries.size >= 8) {
      const [oldest, entry] = this.entries.entries().next().value!;
      clearTimeout(entry.timer);
      this.entries.delete(oldest);
    }
    const timer = setTimeout(() => this.entries.delete(key), 30_000);
    timer.unref();
    this.entries.set(key, { audio, timer });
  }
}
