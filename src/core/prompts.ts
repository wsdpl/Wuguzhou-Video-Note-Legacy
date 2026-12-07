import type { TranscriptSegment } from "../types";
import { fmt } from "./parsers";
import { truncate } from "./util";

export const SYSTEM_PROMPT =
  "你是一位严谨、耐心的视频课程助教。你会收到带时间戳的课程逐字稿，以及可能的视频画面截图。" +
  "回答要忠于材料，不编造逐字稿里没有的事实；公式、术语、代码要准确；使用简体中文和 Markdown。";

export function transcriptForPrompt(segments: TranscriptSegment[], maxChars = 28000): string {
  const lines = segments.map((s) => `[${fmt(s.start)}] ${s.text}`);
  const full = lines.join("\n");
  if (full.length <= maxChars) return full;

  // Keep the beginning, the end, and a time-uniform sample of the middle.
  const budgetPerLine = 90;
  const maxLines = Math.max(40, Math.floor(maxChars / budgetPerLine));
  const step = full.length / maxChars;
  const picked: string[] = [];
  for (let i = 0; i < lines.length && picked.length < maxLines; i++) {
    if (i < 10 || i > lines.length - 10) picked.push(lines[i]);
    else if (i % Math.ceil(step * 1.15) === 0) picked.push(lines[i]);
  }
  return picked.join("\n") + "\n（注：逐字稿过长，以上为按时间均匀抽样的片段。）";
}

export function transcriptWindow(
  segments: TranscriptSegment[],
  time: number,
  windowSeconds = 30,
): TranscriptSegment[] {
  const from = Math.max(0, time - windowSeconds);
  const to = time + windowSeconds;
  const picked = segments.filter((s) => s.end >= from && s.start <= to);
  return picked.length ? picked : segments.slice(0, 1);
}

export function summaryPrompt(title: string, transcript: string): string {
  return `下面是视频《${title}》的带时间戳逐字稿。请生成一份便于复习的核心摘要。

要求：
1. 用 Markdown，标题为「核心摘要」；先用 2-4 句话概括整门课/整段视频在讲什么。
2. 再列出 4-8 个要点，每个要点尽量带上对应时间戳（格式 [mm:ss]）。
3. 最后给出「一句话记住」。
4. 不要复述逐字稿原文，不要写“本视频介绍了”这类空话，直接给结论。
5. 不要输出代码块围栏。

逐字稿：
${transcript}`;
}

export function chaptersPrompt(title: string, transcript: string): string {
  return `请根据视频《${title}》的逐字稿，把内容切分为 4-10 个章节。

只输出 JSON 数组，不要任何解释或代码块围栏，格式：
[{"time":"00:00","title":"章节标题","summary":"一句话概括本章"}]

要求：
- time 必须是逐字稿里真实出现过的时间点附近，格式 mm:ss 或 h:mm:ss。
- 章节按时间升序，第一章从 00:00 开始。
- 标题短而具体（不超过 18 个汉字），summary 不超过 50 个汉字。
- 覆盖整个视频，不要只取开头。

逐字稿：
${transcript}`;
}

export function notesPrompt(title: string, transcript: string): string {
  return `请根据视频《${title}》的逐字稿，生成一份可以直接放进 Obsidian 的结构化精读笔记。

使用 Markdown，包含以下部分（没有内容的可以省略）：
## 课程地图
按时间顺序列出知识骨架，每个节点带 [mm:ss] 时间戳。
## 核心概念
逐个解释关键概念，给出定义、直觉和易错点。
## 公式与推导
用 LaTeX 写出关键公式，并解释每个符号；如果逐字稿没有公式就不要硬造。
## 例题 / 代码
如果出现例题、代码或操作步骤，整理成可复现的形式。
## 自测问题
给出 3-6 个能检验理解的问题，附简短答案。

要求：忠于逐字稿；不确定的地方标注「（逐字稿未展开）」；不要写空泛的套话。

逐字稿：
${transcript}`;
}

export function polishPrompt(text: string, hotwords: string): string {
  return `请修正下面这段语音转写文本中的错别字、同音字、断句和标点，保持原意与口语风格。
${hotwords ? `专有名词/热词参考：${hotwords}` : ""}
只输出修正后的文本，不要解释。

原文：
${text}`;
}

export function qaPrompt(question: string, context: string, title: string): string {
  return `你正在陪用户精读视频《${title}》。

用户的问题：${question}

视频当前时间点附近的逐字稿（含前后各 30 秒）：
${context}

要求：
- 先直接回答问题，再解释为什么。
- 如果逐字稿信息不足，明确说“逐字稿里没有讲”，然后基于画面/常识给出谨慎的补充。
- 需要时用 Markdown 列表、公式或代码；不要超过 500 字。`;
}

export function visionDescribePrompt(extra = ""): string {
  return `请仔细阅读这张视频截图，它可能包含讲义、公式、代码、表格或老师的手写内容。

请输出：
1. 画面里出现的所有文字（按阅读顺序，公式用 LaTeX，代码用 Markdown 代码块）。
2. 对图表/流程/几何关系的客观描述。
3. 如果框选了某个局部，重点解释框选区域。
${extra ? `用户额外说明：${extra}` : ""}

只描述你真实看到的内容，不要猜测看不清的部分。`;
}

export function roiAnswerPrompt(
  question: string,
  visionText: string,
  context: string,
  title: string,
): string {
  return `你正在陪用户精读视频《${title}》。用户在画面上框选了一块区域并提问。

用户的提问：${question}

视觉模型对框选画面的识读结果：
${visionText}

框选时间点前后 30 秒的讲课逐字稿：
${context}

请完成一次“识图 + 讲课上下文”的联合讲解：
1. 先点明框选内容是什么（公式/图表/代码/板书）。
2. 结合老师刚才和接下来讲的话，解释它在当前课程里的作用。
3. 如果涉及公式，逐项解释符号，并指出常见误区。
4. 用 Markdown，控制在 600 字以内。不要编造逐字稿里没有的结论。`;
}

export function ocrPrompt(): string {
  return `请把图片中的内容转成可粘贴进 Obsidian 的 Markdown。

要求：
- 普通文字按原顺序输出；
- 数学公式用 LaTeX（行内 $...$，独立公式 $$...$$）；
- 代码用带语言标记的代码块；
- 表格用 Markdown 表格；
- 不要添加解释、标题或“以下是识别结果”之类的话；看不清的字符用 □ 表示。`;
}

export function clipTitleFromTranscript(
  segments: TranscriptSegment[],
  time: number,
): string {
  if (!segments.length) return `片段 ${fmt(time)}`;
  let idx = 0;
  for (let i = 0; i < segments.length; i++) {
    if (segments[i].start <= time) idx = i;
    else break;
  }
  const text = segments[idx]?.text ?? "";
  return truncate(text, 28) || `片段 ${fmt(time)}`;
}
