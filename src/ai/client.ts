import { requestUrl } from "obsidian";
import type { VideoNoteSettings } from "../settings";
import { sleep } from "../core/util";

export type ContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string | ContentPart[];
}

export interface ChatOptions {
  model?: string;
  temperature?: number;
  maxTokens?: number;
  system?: string;
}

export class AIClient {
  constructor(private getSettings: () => VideoNoteSettings) {}

  get configured(): boolean {
    const s = this.getSettings();
    return Boolean(s.aiApiKey && s.aiBaseUrl);
  }

  get visionConfigured(): boolean {
    const { apiKey, baseUrl, model } = this.visionEndpoint();
    return Boolean(apiKey && baseUrl && model);
  }

  private visionEndpoint(): { baseUrl: string; apiKey: string; model: string } {
    const s = this.getSettings();
    const baseUrl = (s.visionBaseUrl || s.aiBaseUrl || "").trim();
    const sameHost = !s.visionBaseUrl || sameEndpointHost(s.visionBaseUrl, s.aiBaseUrl);
    return {
      baseUrl,
      apiKey: s.visionApiKey || (sameHost ? s.aiApiKey : ""),
      model: officialVisionAlias(baseUrl, s.visionModel),
    };
  }

  async chat(messages: ChatMessage[], options: ChatOptions = {}): Promise<string> {
    const s = this.getSettings();
    if (!s.aiApiKey) throw new Error("请先在设置中填写 AI API Key");
    const model = officialModelAlias(s.aiBaseUrl, options.model || s.chatModel);
    const body: Record<string, unknown> = {
      model,
      messages,
      max_tokens: options.maxTokens ?? s.maxTokens,
      stream: false,
    };
    if (!isReasoningModel(model)) {
      body.temperature = options.temperature ?? s.temperature;
    }
    const data = await this.post(chatCompletionUrl(s.aiBaseUrl), body, s.aiApiKey);
    return extractContent(data);
  }

  async vision(imageDataUrl: string, prompt: string, options: ChatOptions = {}): Promise<string> {
    const { baseUrl, apiKey, model } = this.visionEndpoint();
    if (!apiKey) {
      throw new Error("请先在设置中填写识图 API Key（官方 DeepSeek 会复用 AI Key）");
    }
    if (!baseUrl) throw new Error("请先在设置中填写识图接口地址");
    const resolved = options.model ? officialVisionAlias(baseUrl, options.model) : model;
    if (!resolved) throw new Error("请先在设置中填写识图模型");
    return this.visionAt(baseUrl, apiKey, resolved, imageDataUrl, prompt, options);
  }

  async visionAt(
    baseUrl: string,
    apiKey: string,
    model: string,
    imageDataUrl: string,
    prompt: string,
    options: ChatOptions = {},
  ): Promise<string> {
    const messages: ChatMessage[] = [
      {
        role: "user",
        content: [
          { type: "image_url", image_url: { url: imageDataUrl } },
          { type: "text", text: prompt },
        ],
      },
    ];
    const body: Record<string, unknown> = {
      model,
      messages,
      max_tokens: options.maxTokens ?? this.getSettings().maxTokens,
      stream: false,
    };
    if (!isReasoningModel(model)) {
      body.temperature = options.temperature ?? 0;
    }
    const data = await this.post(chatCompletionUrl(baseUrl), body, apiKey);
    return extractContent(data);
  }

  async listModels(): Promise<string[]> {
    const s = this.getSettings();
    if (!s.aiApiKey) throw new Error("请先填写 API Key");
    const res = await requestUrl({
      url: modelsUrl(s.aiBaseUrl),
      method: "GET",
      headers: { Authorization: `Bearer ${s.aiApiKey}` },
      throw: false,
    });
    if (res.status < 200 || res.status >= 300) throw new Error(describeError(res.status, res.text));
    const data = safeJson(res.text) as { data?: Array<{ id?: string }> };
    return (data?.data || []).map((m) => m.id || "").filter(Boolean);
  }

  private async post(
    url: string,
    body: Record<string, unknown>,
    apiKey: string,
  ): Promise<unknown> {
    let lastError: Error | null = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      let res;
      try {
        const headers: Record<string, string> = { "Content-Type": "application/json" };
        if (apiKey.trim()) headers.Authorization = `Bearer ${apiKey}`;
        res = await requestUrl({
          url,
          method: "POST",
          headers,
          body: JSON.stringify(body),
          throw: false,
        });
      } catch (err) {
        lastError = new Error(`请求失败：${(err as Error).message}`);
        await sleep(700 * (attempt + 1));
        continue;
      }
      if (res.status >= 200 && res.status < 300) {
        const data = safeJson(res.text);
        if (!data) throw new Error("AI 返回了无法解析的响应");
        return data;
      }
      const message = describeError(res.status, res.text);
      if ((res.status === 429 || res.status >= 500) && attempt < 2) {
        lastError = new Error(message);
        await sleep(900 * (attempt + 1));
        continue;
      }
      throw new Error(message);
    }
    throw lastError || new Error("AI 请求失败");
  }
}

export function chatCompletionUrl(base: string): string {
  const url = trimSlash(base.trim());
  if (!url) return "";
  if (/\/chat\/completions$/i.test(url)) return url;
  if (/\/v1$/i.test(url)) return `${url}/chat/completions`;
  if (/\/(api|openai|compatible-mode)$/i.test(url)) return `${url}/v1/chat/completions`;
  return `${url}/v1/chat/completions`;
}

export function modelsUrl(base: string): string {
  const url = trimSlash(base.trim());
  if (!url) return "";
  if (/\/chat\/completions$/i.test(url)) return url.replace(/\/chat\/completions$/i, "/models");
  if (/\/v1$/i.test(url)) return `${url}/models`;
  if (/\/(api|openai|compatible-mode)$/i.test(url)) return `${url}/v1/models`;
  return `${url}/v1/models`;
}

function trimSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

/**
 * DeepSeek's public API does not expose a model literally named "deepseek-v4.1";
 * its current lineup is deepseek-flash / deepseek-v4-pro. Treat v4.1 as the
 * closest official model so a user's existing config keeps working, while a
 * third-party gateway (different base URL) is passed through unchanged.
 */
function officialModelAlias(base: string, model: string): string {
  const value = (model || "").trim();
  if (/api\.deepseek\.com/i.test(base) && /^deepseek-v4(\.1)?$/i.test(value)) {
    return "deepseek-v4-pro";
  }
  return value;
}

/**
 * On the official DeepSeek endpoint only `deepseek-flash` accepts images:
 * `deepseek-v4-pro` silently ignores image parts (and bills almost nothing for
 * them). Map text-only model choices to the multimodal model rather than
 * sending an image the API will ignore.
 */
function officialVisionAlias(base: string, model: string): string {
  const value = (model || "").trim();
  if (/api\.deepseek\.com/i.test(base) && value && !/deepseek-flash/i.test(value)) {
    return "deepseek-flash";
  }
  return value;
}

function sameEndpointHost(a: string, b: string): boolean {
  if (!a || !b) return true;
  try {
    return new URL(a).host.toLowerCase() === new URL(b).host.toLowerCase();
  } catch {
    return trimSlash(a).toLowerCase() === trimSlash(b).toLowerCase();
  }
}

function isReasoningModel(model: string): boolean {
  return /(reasoner|reasoning|\bv4[.-]?pro\b|v4\.1|\bo[134]\b)/i.test(model);
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function extractContent(data: unknown): string {
  const obj = data as {
    choices?: Array<{
      message?: {
        content?: string | ContentPart[];
        reasoning_content?: string;
        reasoning?: string;
      };
    }>;
  };
  const message = obj?.choices?.[0]?.message;
  const content = message?.content;
  if (typeof content === "string" && content.trim()) return content.trim();
  if (Array.isArray(content)) {
    const text = content
      .map((p) => (typeof p === "string" ? p : p.type === "text" ? p.text : ""))
      .join("")
      .trim();
    if (text) return text;
  }
  const reasoning = message?.reasoning_content || message?.reasoning;
  if (typeof reasoning === "string" && reasoning.trim()) return reasoning.trim();
  throw new Error("AI 返回内容为空（推理模型可能把额度用在了 reasoning 上，请调大「最大输出 tokens」）");
}

function describeError(status: number, text: string): string {
  let detail = text;
  const data = safeJson(text) as { error?: { message?: string } | string; message?: string };
  if (data?.error) {
    detail = typeof data.error === "string" ? data.error : data.error.message || text;
  } else if (data?.message) {
    detail = data.message;
  }
  return `AI 请求失败（HTTP ${status}）：${String(detail).slice(0, 300)}`;
}
