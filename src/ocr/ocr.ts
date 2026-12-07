import { requestUrl } from "obsidian";
import type { VideoNoteSettings } from "../settings";
import { ocrPrompt } from "../core/prompts";
import { AIClient } from "../ai/client";

const BAIDU_TOKEN_URL = "https://aip.baidubce.com/oauth/2.0/token";

interface BaiduOcrResponse {
  words_result?: Array<{ words?: string }>;
  words_result_num?: number;
  error_code?: number;
  error_msg?: string;
}

/**
 * OCR with three routes:
 * - vision: use the configured vision model (works with Qwen-VL / GPT-4o)
 * - baidu: Baidu PP-OCRv5 with API Key + Secret Key (or a pre-issued access token)
 * - custom: any OpenAI-compatible vision endpoint
 */
export class OcrService {
  private baiduToken = "";
  private baiduExpiresAt = 0;

  constructor(
    private ai: AIClient,
    private getSettings: () => VideoNoteSettings,
  ) {}

  get configured(): boolean {
    const s = this.getSettings();
    if (s.ocrProvider === "vision") return this.ai.visionConfigured;
    if (s.ocrProvider === "custom") {
      return Boolean(s.ocrApiUrl && s.ocrModel);
    }
    return Boolean(s.ocrAccessToken || (s.ocrApiKey && s.ocrSecretKey));
  }

  async recognize(imageDataUrl: string): Promise<string> {
    const s = this.getSettings();
    if (s.ocrProvider === "custom") {
      if (!s.ocrApiUrl) throw new Error("请先在设置中填写自定义 OCR 接口地址");
      if (!s.ocrModel) throw new Error("请先在设置中填写自定义 OCR 模型");
      return this.ai.visionAt(s.ocrApiUrl, s.ocrApiKey, s.ocrModel, imageDataUrl, ocrPrompt(), {
        temperature: 0,
      });
    }
    if (s.ocrProvider === "baidu") {
      return this.recognizeBaidu(imageDataUrl);
    }
    return this.ai.vision(imageDataUrl, ocrPrompt(), { temperature: 0 });
  }

  private async recognizeBaidu(imageDataUrl: string): Promise<string> {
    const s = this.getSettings();
    const apiUrl = s.ocrApiUrl || "https://aip.baidubce.com/rest/2.0/ocr/v1/pp_ocrv5";
    const base64 = imageDataUrl.replace(/^data:image\/[a-z0-9.+-]+;base64,/i, "");
    let token = await this.getBaiduToken(false);
    let data = await this.requestBaidu(apiUrl, token, base64, s);
    if (data.error_code === 110 || data.error_code === 111) {
      token = await this.getBaiduToken(true);
      data = await this.requestBaidu(apiUrl, token, base64, s);
    }
    if (data.error_code) {
      throw new Error(`百度 OCR 错误 ${data.error_code}：${data.error_msg || "未知错误"}`);
    }
    const lines = (data.words_result || [])
      .map((item) => (item.words || "").trim())
      .filter(Boolean);
    if (!lines.length) throw new Error("OCR 没有识别到文字");
    return lines.join("\n");
  }

  private async getBaiduToken(force: boolean): Promise<string> {
    const s = this.getSettings();
    if (s.ocrAccessToken.trim()) return s.ocrAccessToken.trim();
    if (!force && this.baiduToken && Date.now() < this.baiduExpiresAt) return this.baiduToken;
    if (!s.ocrApiKey || !s.ocrSecretKey) {
      throw new Error("百度 OCR 需要填写 API Key 与 Secret Key，或直接填写 Access Token");
    }
    const url =
      `${BAIDU_TOKEN_URL}?grant_type=client_credentials` +
      `&client_id=${encodeURIComponent(s.ocrApiKey.trim())}` +
      `&client_secret=${encodeURIComponent(s.ocrSecretKey.trim())}`;
    const res = await requestUrl({ url, method: "GET", throw: false });
    const data = safeJson(res.text) as {
      access_token?: string;
      expires_in?: number;
      error?: string;
      error_description?: string;
    };
    if (res.status < 200 || res.status >= 300 || !data?.access_token) {
      throw new Error(
        `百度 OCR 获取 token 失败：${data?.error_description || data?.error || `HTTP ${res.status}`}`,
      );
    }
    this.baiduToken = data.access_token;
    const expires = Number(data.expires_in) || 2592000;
    this.baiduExpiresAt = Date.now() + Math.max(60, expires - 120) * 1000;
    return this.baiduToken;
  }

  private async requestBaidu(
    apiUrl: string,
    token: string,
    base64: string,
    s: VideoNoteSettings,
  ): Promise<BaiduOcrResponse> {
    const form = new URLSearchParams({
      image: base64,
      language_type: s.ocrLanguage || "CHN_ENG",
      detect_direction: "true",
      paragraph: s.ocrParagraph ? "true" : "false",
    });
    const separator = apiUrl.includes("?") ? "&" : "?";
    const res = await requestUrl({
      url: `${apiUrl}${separator}access_token=${encodeURIComponent(token)}`,
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
      throw: false,
    });
    const data = safeJson(res.text) as BaiduOcrResponse;
    if (!data) throw new Error(`百度 OCR 返回了无法解析的响应（HTTP ${res.status}）`);
    return data;
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
