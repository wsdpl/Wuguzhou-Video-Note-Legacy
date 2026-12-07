/*
 * Tiny assertion runner for the pure parsing / formatting helpers.
 * Bundled by esbuild to tests/bundle.cjs and executed with node.
 */
import {
  parseBilibiliSubtitle,
  parseChapters,
  parseSrt,
  parseVtt,
  parseWhisperJson,
  findSegmentIndex,
  segmentsToPrompt,
} from "./parsers";
import {
  allocateSegments,
  extractJson,
  formatTime,
  parseTimeInput,
  sanitizeFilename,
  splitSentences,
  truncate,
} from "./util";

let passed = 0;
let failed = 0;

function eq(name: string, actual: unknown, expected: unknown): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    passed++;
    console.log(`  ok   ${name}`);
  } else {
    failed++;
    console.log(`  FAIL ${name}\n       expected ${e}\n       actual   ${a}`);
  }
}

function ok(name: string, condition: boolean): void {
  eq(name, Boolean(condition), true);
}

console.log("formatting");
eq("formatTime 0", formatTime(0), "00:00");
eq("formatTime 65", formatTime(65), "01:05");
eq("formatTime 3661", formatTime(3661), "1:01:01");
eq("formatTime forceHours", formatTime(65, true), "0:01:05");
eq("parseTimeInput mm:ss", parseTimeInput("1:05"), 65);
eq("parseTimeInput hh:mm:ss", parseTimeInput("01:02:03"), 3723);
eq("parseTimeInput number", parseTimeInput(42), 42);
eq("parseTimeInput invalid", parseTimeInput("abc"), 0);
eq("truncate", truncate("abcdef", 4), "abc…");
eq("sanitizeFilename", sanitizeFilename('a/b:c*?"<>|'), "a b c");

console.log("sentences");
eq("splitSentences basic", splitSentences("第一句。第二句！第三句？"), ["第一句。", "第二句！", "第三句？"]);
const pieces = splitSentences("先看注意力机制。它本质是加权求和，权重来自 QK 点积。");
eq("splitSentences count", pieces.length, 2);
const allocated = allocateSegments(pieces, 0, 10);
eq("allocateSegments count", allocated.length, 2);
eq("allocateSegments starts at 0", allocated[0].start, 0);
eq("allocateSegments ends at 10", allocated[1].end, 10);

console.log("srt / vtt");
const srt = `1
00:00:01,000 --> 00:00:03,500
注意力本质上是加权求和。

2
00:00:03,500 --> 00:00:06,000
权重来自 Q 与 K 的点积。
`;
const srtSegments = parseSrt(srt);
eq("parseSrt count", srtSegments.length, 2);
eq("parseSrt first start", srtSegments[0].start, 1);
eq("parseSrt first text", srtSegments[0].text, "注意力本质上是加权求和。");
const vtt = `WEBVTT

00:00:01.000 --> 00:00:03.500
softmax 被推到饱和区。

00:03.500 --> 00:06.000
梯度会变得极小。
`;
const vttSegments = parseVtt(vtt);
eq("parseVtt count", vttSegments.length, 2);
eq("parseVtt short timestamp", vttSegments[1].start, 3.5);
eq("parseVtt text", vttSegments[0].text, "softmax 被推到饱和区。");

console.log("bilibili / whisper");
const bili = {
  body: [
    { from: 8.18, to: 9.5, content: "注意力，本质上是一种加权求和。" },
    { from: 9.5, to: 11, content: "权重来自查询 Q 与键 K 的点积相似度。" },
  ],
};
const biliSegments = parseBilibiliSubtitle(bili);
eq("parseBilibili count", biliSegments.length, 2);
eq("parseBilibili start", biliSegments[0].start, 8.18);
const whisper = {
  transcription: [
    { offsets: { from: 1000, to: 2400 }, text: "第一句。" },
    { offsets: { from: 2400, to: 4000 }, text: "第二句。" },
  ],
};
const whisperSegments = parseWhisperJson(whisper);
eq("parseWhisper count", whisperSegments.length, 2);
eq("parseWhisper ms to seconds", whisperSegments[1].start, 2.4);

console.log("lookup / prompt");
eq("findSegmentIndex first", findSegmentIndex(srtSegments, 1.2), 0);
eq("findSegmentIndex second", findSegmentIndex(srtSegments, 4), 1);
eq("findSegmentIndex before clamps to first", findSegmentIndex(srtSegments, 0.2), 0);
ok("segmentsToPrompt has timestamp", segmentsToPrompt(srtSegments).includes("[00:01]"));

console.log("chapters / json");
const chapters = parseChapters(
  '[{"time":0,"title":"直觉","summary":"为什么要看其它词"},{"time":"08:18","title":"点积","summary":""}]',
);
eq("parseChapters json count", chapters.length, 2);
eq("parseChapters json time", chapters[1].time, 498);
const mdChapters = parseChapters("- 00:00 直觉\n- 08:18 点积相似度\n- 12:40 多头并行");
eq("parseChapters markdown count", mdChapters.length, 3);
eq("parseChapters markdown time", mdChapters[1].time, 498);
const fenced = extractJson<Array<{ time: number; title: string }>>(
  '这是结果：\n```json\n[{"time": 3, "title": "x"}]\n```',
);
eq("extractJson array", fenced?.[0].title, "x");
eq("extractJson invalid", extractJson("nothing here"), null);

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
