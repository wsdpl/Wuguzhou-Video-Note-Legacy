import type { Chapter, TranscriptDoc, VideoItem } from "../types";
import { fmt, parseChapters } from "../core/parsers";
import {
  chaptersPrompt,
  notesPrompt,
  ocrPrompt,
  polishPrompt,
  qaPrompt,
  roiAnswerPrompt,
  summaryPrompt,
  transcriptForPrompt,
  transcriptWindow,
  visionDescribePrompt,
} from "../core/prompts";
import { extractJson, splitSentences, truncate } from "../core/util";
import { AIClient } from "./client";

export interface RoiAnswer {
  vision: string;
  answer: string;
  from: number;
  to: number;
  count: number;
}

export class AiFeatures {
  constructor(private ai: AIClient) {}

  async chapters(video: VideoItem, doc: TranscriptDoc): Promise<Chapter[]> {
    const transcript = transcriptForPrompt(doc.segments);
    const text = await this.ai.chat([
      { role: "user", content: chaptersPrompt(video.title, transcript) },
    ]);
    const chapters = parseChapters(text);
    if (!chapters.length) throw new Error("AI 没有返回可解析的章节，请重试");
    return chapters;
  }

  async summary(video: VideoItem, doc: TranscriptDoc): Promise<string> {
    const transcript = transcriptForPrompt(doc.segments);
    return this.ai.chat([{ role: "user", content: summaryPrompt(video.title, transcript) }]);
  }

  async notes(video: VideoItem, doc: TranscriptDoc): Promise<string> {
    const transcript = transcriptForPrompt(doc.segments);
    return this.ai.chat([
      { role: "user", content: notesPrompt(video.title, transcript) },
      { role: "system", content: "输出结构清晰的 Markdown，不要使用代码块围栏包裹整篇笔记。" },
    ]);
  }

  async ask(video: VideoItem, doc: TranscriptDoc, question: string, time: number): Promise<string> {
    const window = transcriptWindow(doc.segments, time, 30);
    const context = window.map((s) => `[${fmt(s.start)}] ${s.text}`).join("\n");
    return this.ai.chat([
      { role: "system", content: "你是一位严谨的视频课程助教。" },
      { role: "user", content: qaPrompt(question, context, video.title) },
    ]);
  }

  async roi(
    video: VideoItem,
    doc: TranscriptDoc | null,
    imageDataUrl: string,
    question: string,
    time: number,
  ): Promise<RoiAnswer> {
    const vision = await this.ai.vision(imageDataUrl, visionDescribePrompt(question));
    const window = doc ? transcriptWindow(doc.segments, time, 30) : [];
    const context = window.length
      ? window.map((s) => `[${fmt(s.start)}] ${s.text}`).join("\n")
      : "（该视频还没有逐字稿，只能依据画面回答。）";
    const answer = await this.ai.chat([
      { role: "system", content: "你是一位严谨的视频课程助教。" },
      {
        role: "user",
        content: roiAnswerPrompt(question || "请讲解框选内容", vision, context, video.title),
      },
    ]);
    return {
      vision,
      answer,
      from: window.length ? window[0].start : time,
      to: window.length ? window[window.length - 1].end : time,
      count: window.length,
    };
  }

  async ocr(imageDataUrl: string): Promise<string> {
    return this.ai.vision(imageDataUrl, ocrPrompt(), { temperature: 0 });
  }

  async polishTranscript(doc: TranscriptDoc): Promise<TranscriptDoc> {
    const segments = [...doc.segments];
    const batch = 24;
    for (let i = 0; i < segments.length; i += batch) {
      const slice = segments.slice(i, i + batch);
      const items = slice.map((s, j) => ({ i: i + j, text: s.text }));
      const prompt =
        "请修正下面语音转写片段的错别字、同音字与标点，保持原意和口语风格。" +
        "只输出 JSON 数组，不要解释，格式：[{\"i\":0,\"text\":\"修正后的文本\"}]。\n\n" +
        JSON.stringify(items);
      const output = await this.ai.chat([{ role: "user", content: prompt }], {
        temperature: 0.1,
        maxTokens: 1800,
      });
      const parsed = extractJson<Array<{ i: number; text: string }>>(output);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (typeof item.i === "number" && typeof item.text === "string" && segments[item.i]) {
            segments[item.i] = { ...segments[item.i], text: item.text.trim() };
          }
        }
      }
    }
    return { ...doc, segments, createdAt: Date.now(), model: `${doc.model || "asr"} + AI 润色` };
  }

  /** Split long ASR text into sentence-level segments inside [start, end]. */
  splitForTimeline(text: string, start: number, end: number): Array<{ start: number; end: number; text: string }> {
    const parts = splitSentences(text);
    if (!parts.length) return [];
    const totalChars = parts.reduce((n, p) => n + p.length, 0) || 1;
    let cursor = start;
    return parts.map((part) => {
      const span = ((end - start) * part.length) / totalChars;
      const seg = { start: round(cursor), end: round(cursor + span), text: part };
      cursor += span;
      return seg;
    });
  }

  clipTitle(fallbackTime: number, text: string): string {
    return truncate(text, 28) || `片段 ${fmt(fallbackTime)}`;
  }

  async polishText(text: string, hotwords: string): Promise<string> {
    return this.ai.chat([{ role: "user", content: polishPrompt(text, hotwords) }], {
      temperature: 0.1,
    });
  }
}

function round(n: number): number {
  return Math.round(n * 100) / 100;
}
