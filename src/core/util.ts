/** Small pure helpers shared by the plugin and the dev tests. */

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function pad2(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

/** 08:24 or 1:02:03 */
export function formatTime(seconds: number, forceHours = false): string {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
  const s = Math.floor(seconds % 60);
  const m = Math.floor((seconds / 60) % 60);
  const h = Math.floor(seconds / 3600);
  if (h > 0 || forceHours) return `${h}:${pad2(m)}:${pad2(s)}`;
  return `${pad2(m)}:${pad2(s)}`;
}

/** 1:02:03, 08:24, 504, 504.2 */
export function parseTimeInput(input: string | number): number {
  if (typeof input === "number") return Number.isFinite(input) ? input : 0;
  const raw = input.trim();
  if (!raw) return 0;
  if (/^\d+(\.\d+)?$/.test(raw)) return Number(raw);
  const parts = raw.split(":").map((p) => Number(p));
  if (parts.some((p) => !Number.isFinite(p))) return 0;
  let seconds = 0;
  for (const part of parts) seconds = seconds * 60 + part;
  return seconds;
}

/** 64-bit-ish unsigned hash used for filenames / stable ids. */
export function hashString(str: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, "0") + (h1 >>> 0).toString(16).padStart(8, "0");
}

export function uid(prefix = ""): string {
  return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

export function sanitizeFilename(name: string, fallback = "video"): string {
  const cleaned = name
    .replace(/[\\/:*?"<>|\r\n\t]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[.\s]+|[.\s]+$/g, "")
    .slice(0, 80)
    .trim();
  return cleaned || fallback;
}

export function sanitizePathSegment(name: string): string {
  return name
    .replace(/[\\:*?"<>|\r\n\t]/g, "_")
    .replace(/\/+/g, "/")
    .replace(/^\/|\/$/g, "");
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return text.slice(0, Math.max(0, max - 1)).trimEnd() + "…";
}

export function stripTags(text: string): string {
  return text
    .replace(/<br\s*\/?>(\n)?/gi, "\n")
    .replace(/<\/?[^>]+>/g, "")
    .replace(/\{\\[^}]+\}/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

/** Split Chinese/English prose into sentence-ish chunks, keeping punctuation. */
export function splitSentences(text: string): string[] {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) return [];
  const parts = normalized
    .split(/(?<=[。！？!?;；…])\s*/g)
    .map((s) => s.trim())
    .filter(Boolean);
  const out: string[] = [];
  for (const part of parts) {
    if (part.length <= 90) {
      out.push(part);
      continue;
    }
    // Long English sentences: split at ". " as a fallback.
    const sub = part.split(/(?<=[.!?])\s+/g).map((s) => s.trim()).filter(Boolean);
    if (sub.length > 1) out.push(...sub);
    else out.push(part);
  }
  return out;
}

/** Distribute sentence text over a fixed duration window. */
export function allocateSegments(
  sentences: string[],
  start: number,
  end: number,
): Array<{ start: number; end: number; text: string }> {
  const clean = sentences.filter((s) => s.trim().length > 0);
  if (!clean.length) return [];
  const totalChars = clean.reduce((sum, s) => sum + s.length, 0) || clean.length;
  const duration = Math.max(1, end - start);
  const minDuration = Math.min(1.2, duration / clean.length);
  let cursor = start;
  const result: Array<{ start: number; end: number; text: string }> = [];
  for (let i = 0; i < clean.length; i++) {
    const share = clean[i].length / totalChars;
    let segEnd = cursor + Math.max(minDuration, duration * share);
    if (i === clean.length - 1) segEnd = end;
    if (segEnd > end) segEnd = end;
    if (segEnd <= cursor) segEnd = Math.min(end, cursor + 0.4);
    result.push({ start: cursor, end: segEnd, text: clean[i] });
    cursor = segEnd;
  }
  return result;
}

export function debounce<T extends (...args: any[]) => void>(fn: T, wait: number): T {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const wrapped = (...args: any[]) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      fn(...args);
    }, wait);
  };
  (wrapped as any).cancel = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  return wrapped as T;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function stripCodeFence(text: string): string {
  const trimmed = text.trim();
  const m = trimmed.match(/^```(?:json|markdown|md)?\s*\n([\s\S]*?)\n```$/i);
  return m ? m[1].trim() : trimmed;
}

/** Extract the first JSON array/object from model output. */
export function extractJson<T = unknown>(text: string): T | null {
  const cleaned = stripCodeFence(text);
  const firstBracket = cleaned.indexOf("[");
  const firstBrace = cleaned.indexOf("{");
  const startCandidates = [firstBracket, firstBrace].filter((i) => i >= 0);
  if (!startCandidates.length) return null;
  const start = Math.min(...startCandidates);
  const opener = cleaned[start];
  const closer = opener === "[" ? "]" : "}";
  const end = cleaned.lastIndexOf(closer);
  if (end <= start) return null;
  try {
    return JSON.parse(cleaned.slice(start, end + 1)) as T;
  } catch {
    return null;
  }
}

export function gradientFor(seed: string): [string, string, string] {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  const hue = hash % 360;
  return [
    `hsl(${hue} 64% 56%)`,
    `hsl(${(hue + 42) % 360} 70% 46%)`,
    `hsl(${(hue + 180) % 360} 62% 38%)`,
  ];
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i++;
  }
  return `${value.toFixed(value >= 100 || i === 0 ? 0 : 1)} ${units[i]}`;
}

export function isProbablyUrl(text: string): boolean {
  return /^https?:\/\//i.test(text.trim());
}

export function extractFirstUrl(text: string): string | null {
  const m = text.match(/https?:\/\/[^\s<>"'）)】]+/i);
  return m ? m[0] : null;
}

export function normalizeNewlines(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}
