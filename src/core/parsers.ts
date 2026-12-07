import type { Chapter, TranscriptSegment } from "../types";
import { normalizeNewlines, parseTimeInput, splitSentences, stripTags } from "./util";

const TIME_RE =
  /(\d{1,3}):(\d{2}):(\d{2})[,.](\d{1,3})\s*-->\s*(\d{1,3}):(\d{2}):(\d{2})[,.](\d{1,3})/;
const VTT_TIME_RE =
  /(\d{1,3}:)?(\d{1,2}):(\d{2})[.,](\d{1,3})\s*-->\s*(\d{1,3}:)?(\d{1,2}):(\d{2})[.,](\d{1,3})/;

function timeFromMatch(h: string | undefined, m: string, s: string, ms: string): number {
  const hours = h ? parseInt(h.replace(":", ""), 10) : 0;
  return hours * 3600 + parseInt(m, 10) * 60 + parseInt(s, 10) + parseInt(ms.padEnd(3, "0"), 10) / 1000;
}

export function parseSrt(input: string): TranscriptSegment[] {
  const lines = normalizeNewlines(input).split("\n");
  const segments: TranscriptSegment[] = [];
  let i = 0;
  while (i < lines.length) {
    const m = lines[i].match(TIME_RE);
    if (!m) {
      i++;
      continue;
    }
    const start = timeFromMatch(m[1], m[2], m[3], m[4]);
    const end = timeFromMatch(m[5], m[6], m[7], m[8]);
    i++;
    const textLines: string[] = [];
    while (i < lines.length && lines[i].trim() !== "" && !TIME_RE.test(lines[i])) {
      textLines.push(lines[i]);
      i++;
    }
    const text = stripTags(textLines.join(" ")).replace(/\s+/g, " ").trim();
    if (text) segments.push({ start, end: Math.max(end, start + 0.2), text });
  }
  return normalizeSegments(segments);
}

export function parseVtt(input: string): TranscriptSegment[] {
  const lines = normalizeNewlines(input).split("\n");
  const segments: TranscriptSegment[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const m = line.match(VTT_TIME_RE);
    if (!m) {
      i++;
      continue;
    }
    const start = timeFromMatch(m[1], m[2], m[3], m[4]);
    const end = timeFromMatch(m[5], m[6], m[7], m[8]);
    i++;
    const textLines: string[] = [];
    while (i < lines.length && lines[i].trim() !== "" && !VTT_TIME_RE.test(lines[i])) {
      if (!/^(NOTE|STYLE|REGION)\b/.test(lines[i])) textLines.push(lines[i]);
      i++;
    }
    const text = stripTags(textLines.join(" "))
      .replace(/\s+/g, " ")
      .trim();
    if (text) segments.push({ start, end: Math.max(end, start + 0.2), text });
  }
  return normalizeSegments(segments);
}

interface BilibiliSubtitleBody {
  body?: Array<{ from: number; to: number; content: string }>;
}

export function parseBilibiliSubtitle(input: string | BilibiliSubtitleBody): TranscriptSegment[] {
  let data: BilibiliSubtitleBody;
  if (typeof input === "string") {
    try {
      data = JSON.parse(input) as BilibiliSubtitleBody;
    } catch {
      return [];
    }
  } else {
    data = input;
  }
  const body = Array.isArray(data.body) ? data.body : [];
  return normalizeSegments(
    body
      .map((item) => ({
        start: Number(item.from) || 0,
        end: Math.max(Number(item.to) || 0, (Number(item.from) || 0) + 0.2),
        text: stripTags(String(item.content || "")).replace(/\s+/g, " ").trim(),
      }))
      .filter((s) => s.text),
  );
}

interface WhisperJson {
  transcription?: Array<{ offsets?: { from?: number; to?: number }; text?: string }>;
  segments?: Array<{ start?: number; end?: number; text?: string }>;
}

export function parseWhisperJson(input: string | WhisperJson): TranscriptSegment[] {
  let data: WhisperJson;
  if (typeof input === "string") {
    try {
      data = JSON.parse(input) as WhisperJson;
    } catch {
      return [];
    }
  } else {
    data = input;
  }
  const out: TranscriptSegment[] = [];
  if (Array.isArray(data.transcription)) {
    for (const item of data.transcription) {
      const start = (item.offsets?.from ?? 0) / 1000;
      const end = (item.offsets?.to ?? 0) / 1000;
      const text = String(item.text || "").trim();
      if (text) out.push({ start, end: Math.max(end, start + 0.2), text });
    }
  } else if (Array.isArray(data.segments)) {
    for (const item of data.segments) {
      const start = Number(item.start) || 0;
      const end = Number(item.end) || 0;
      const text = String(item.text || "").trim();
      if (text) out.push({ start, end: Math.max(end, start + 0.2), text });
    }
  }
  return normalizeSegments(out);
}

export function normalizeSegments(segments: TranscriptSegment[]): TranscriptSegment[] {
  const sorted = segments
    .map((s) => ({
      start: Math.max(0, Number(s.start) || 0),
      end: Math.max(0, Number(s.end) || 0),
      text: String(s.text || "").replace(/\s+/g, " ").trim(),
    }))
    .filter((s) => s.text)
    .sort((a, b) => a.start - b.start);

  const out: TranscriptSegment[] = [];
  for (const seg of sorted) {
    if (!out.length) {
      out.push({ ...seg, end: Math.max(seg.end, seg.start + 0.2) });
      continue;
    }
    const last = out[out.length - 1];
    // Drop exact duplicates produced by overlapping subtitle tracks.
    if (last.text === seg.text && Math.abs(last.start - seg.start) < 0.5) continue;
    if (seg.start < last.end - 0.05) {
      // Keep overlap but make ordering sane.
      last.end = Math.max(last.start + 0.2, Math.min(last.end, seg.start));
    }
    out.push({ ...seg, end: Math.max(seg.end, seg.start + 0.2) });
  }
  return out;
}

/** Binary search: the segment covering (or nearest before) `time`. */
export function findSegmentIndex(segments: TranscriptSegment[], time: number): number {
  if (!segments.length) return -1;
  let lo = 0;
  let hi = segments.length - 1;
  let ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (segments[mid].start <= time + 0.001) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

export function segmentAt(segments: TranscriptSegment[], time: number): TranscriptSegment | null {
  const idx = findSegmentIndex(segments, time);
  if (idx < 0) return null;
  return segments[idx];
}

export function segmentsToPrompt(segments: TranscriptSegment[]): string {
  return segments
    .map((s) => `[${fmt(s.start)}] ${s.text}`)
    .join("\n");
}

export function segmentsToPlainText(segments: TranscriptSegment[]): string {
  return segments.map((s) => s.text).join("");
}

export function fmt(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
  return `${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}

/** Paragraphs for the transcript panel: merge consecutive cues into readable blocks. */
export function buildParagraphs(segments: TranscriptSegment[], maxGap = 2.2): TranscriptSegment[][] {
  const paragraphs: TranscriptSegment[][] = [];
  let current: TranscriptSegment[] = [];
  for (const seg of segments) {
    if (!current.length) {
      current.push(seg);
      continue;
    }
    const prev = current[current.length - 1];
    const gap = seg.start - prev.end;
    const combinedLength = current.reduce((n, s) => n + s.text.length, 0);
    if (gap > maxGap || combinedLength > 140) {
      paragraphs.push(current);
      current = [seg];
    } else {
      current.push(seg);
    }
  }
  if (current.length) paragraphs.push(current);
  return paragraphs;
}

export function expandChunk(
  text: string,
  start: number,
  end: number,
): TranscriptSegment[] {
  const sentences = splitSentences(text);
  if (!sentences.length) return [];
  const duration = Math.max(0.8, end - start);
  const totalChars = sentences.reduce((sum, s) => sum + s.length, 0) || sentences.length;
  const minDuration = Math.min(1.0, duration / sentences.length);
  let cursor = start;
  const out: TranscriptSegment[] = [];
  for (let i = 0; i < sentences.length; i++) {
    const share = sentences[i].length / totalChars;
    let segEnd = i === sentences.length - 1 ? end : cursor + Math.max(minDuration, duration * share);
    if (segEnd > end) segEnd = end;
    if (segEnd <= cursor) segEnd = Math.min(end, cursor + 0.3);
    out.push({ start: cursor, end: segEnd, text: sentences[i] });
    cursor = segEnd;
  }
  return out;
}

export function parseChapters(text: string): Chapter[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  // Preferred: JSON array.
  const start = trimmed.indexOf("[");
  const end = trimmed.lastIndexOf("]");
  if (start >= 0 && end > start) {
    try {
      const arr = JSON.parse(trimmed.slice(start, end + 1)) as Array<{
        time?: string | number;
        title?: string;
        summary?: string;
      }>;
      if (Array.isArray(arr)) {
        return arr
          .map((item) => ({
            time:
              typeof item.time === "number"
                ? item.time
                : parseTimeInput(String(item.time ?? "0")),
            title: String(item.title ?? "").trim(),
            summary: item.summary ? String(item.summary).trim() : undefined,
          }))
          .filter((c) => c.title)
          .sort((a, b) => a.time - b.time);
      }
    } catch {
      // Fall through to line parsing.
    }
  }
  // Fallback: "- 00:00 Title" lines.
  const out: Chapter[] = [];
  for (const line of trimmed.split("\n")) {
    const m = line.match(/^\s*[-*]?\s*\[?(\d{1,2}:\d{2}(?::\d{2})?)\]?\s*[-–—:：]?\s*(.+)$/);
    if (m) out.push({ time: parseTimeInput(m[1]), title: m[2].trim() });
  }
  return out;
}
