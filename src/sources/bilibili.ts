import { Platform, requestUrl } from "obsidian";
import { crypto, https } from "../node";
import type {
  BilibiliEpisode,
  BilibiliMeta,
  BilibiliPage,
  BilibiliSeason,
  TranscriptDoc,
} from "../types";
import { normalizeSegments, parseBilibiliSubtitle } from "../core/parsers";

export interface ParsedBilibiliInput {
  bvid?: string;
  aid?: number;
  page: number;
}

const BILI_API = "https://api.bilibili.com/x/web-interface";
const BILI_HEADERS = {
  Referer: "https://www.bilibili.com/",
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
};

const WBI_MIXIN_TAB = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49,
  33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40, 61,
  26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36,
  20, 34, 44, 52,
];
let wbiCache: { mixin: string; expiresAt: number } | null = null;

export function parseBilibiliInput(text: string): ParsedBilibiliInput | null {
  const bv = text.match(/BV[0-9A-Za-z]{10}/);
  const av = text.match(/\bav(\d+)\b/i);
  const pageMatch = text.match(/[?&]p=(\d+)/);
  const page = pageMatch ? Math.max(1, parseInt(pageMatch[1], 10)) : 1;
  if (bv) return { bvid: bv[0], page };
  if (av) return { aid: parseInt(av[1], 10), page };
  const short = text.match(/https?:\/\/b23\.tv\/[A-Za-z0-9]+/);
  if (short) return null;
  return null;
}

export function bilibiliVideoUrl(bvid: string, page = 1): string {
  return `https://www.bilibili.com/video/${bvid}${page > 1 ? `?p=${page}` : ""}`;
}

export function bilibiliEmbedUrl(bvid: string, page = 1): string {
  return `https://player.bilibili.com/player.html?bvid=${encodeURIComponent(
    bvid,
  )}&page=${page}&high_quality=1&danmaku=0&autoplay=0`;
}

export async function fetchBilibiliMeta(input: ParsedBilibiliInput): Promise<BilibiliMeta> {
  const query = input.bvid ? `bvid=${encodeURIComponent(input.bvid)}` : `aid=${input.aid}`;
  const res = await getJson(`${BILI_API}/view?${query}`);
  const data = res.data as {
    bvid: string;
    aid: number;
    title: string;
    desc: string;
    pic: string;
    duration: number;
    owner?: { name?: string };
    pages?: Array<{ cid: number; page: number; part: string; duration: number }>;
    ugc_season?: RawSeason;
  };
  const pages: BilibiliPage[] = (data.pages || []).map((p) => ({
    cid: p.cid,
    page: p.page,
    part: p.part || `P${p.page}`,
    duration: p.duration,
  }));
  if (!pages.length) {
    pages.push({ cid: 0, page: 1, part: data.title, duration: data.duration });
  }
  return {
    bvid: data.bvid,
    aid: data.aid,
    title: data.title,
    desc: data.desc || "",
    owner: data.owner?.name || "",
    cover: data.pic,
    pages,
    duration: data.duration,
    season: mapSeason(data.ugc_season, data.title),
  };
}

interface RawSeasonEpisode {
  bvid?: string;
  cid?: number;
  title?: string;
  duration?: number;
  page?:
    | number
    | { cid?: number; page?: number; part?: string; duration?: number };
  arc?: { duration?: number; pic?: string; title?: string };
}

interface RawSeason {
  id?: number;
  title?: string;
  sections?: Array<{ title?: string; episodes?: RawSeasonEpisode[] }>;
}

function mapSeason(raw: RawSeason | undefined, fallbackTitle: string): BilibiliSeason | undefined {
  if (!raw || !Array.isArray(raw.sections)) return undefined;
  const seen = new Set<string>();
  const episodes: BilibiliEpisode[] = [];
  for (const section of raw.sections) {
    for (const ep of section.episodes || []) {
      if (!ep.bvid) continue;
      const pageObj = typeof ep.page === "object" ? ep.page : undefined;
      const pageNo = typeof ep.page === "number" ? ep.page : pageObj?.page || 1;
      const key = `${ep.bvid}:${pageNo}`;
      if (seen.has(key)) continue;
      seen.add(key);
      episodes.push({
        bvid: ep.bvid,
        cid: ep.cid || pageObj?.cid || 0,
        page: pageNo,
        title: ep.title || pageObj?.part || ep.bvid,
        duration: ep.duration || ep.arc?.duration || pageObj?.duration || 0,
        cover: ep.arc?.pic,
        section: section.title || undefined,
      });
    }
  }
  if (!episodes.length) return undefined;
  return {
    id: raw.id || 0,
    title: raw.title || fallbackTitle,
    episodes,
  };
}

export async function fetchBilibiliSubtitle(
  bvid: string,
  cid: number,
  cookie = "",
  aid = 0,
): Promise<TranscriptDoc | null> {
  if (!cid) return null;
  let lastError: Error | null = null;
  let endpoint = aid
    ? `https://api.bilibili.com/x/player/v2?aid=${aid}&cid=${cid}`
    : `https://api.bilibili.com/x/player/v2?bvid=${encodeURIComponent(bvid)}&cid=${cid}`;
  if (aid) {
    try {
      endpoint = await wbiSubtitleUrl(aid, cid, cookie);
    } catch {
      // WBI 签名失败时退回普通接口。
    }
  }

  // B站字幕接口在高峰期偶发返回空 subtitle_url 或其它视频的缓存链接。
  // 正常 AI 字幕的文件名以 "<aid><cid>" 开头，用它校验并重试。
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const res = await getJsonHttps(endpoint, cookie);
    const subtitles = (res.data as {
      subtitle?: { subtitles?: Array<{ lan: string; lan_doc: string; subtitle_url: string }> };
    })?.subtitle?.subtitles;
    if (!subtitles?.length) {
      lastError = new Error(
        cookie
          ? "这个视频没有可用字幕（B站可能未生成 AI 字幕），可以改用 AI 语音转写"
          : "B站字幕接口需要登录状态：请先在插件设置里填写 cookies.txt",
      );
      await sleep(300);
      continue;
    }
    const preferred =
      subtitles.find((s) => /zh-CN|zh-Hans|ai-zh/i.test(s.lan)) || subtitles[0];
    if (!preferred.subtitle_url) {
      lastError = new Error("B站 AI 字幕尚未生成或不可用，请稍后重试，或改用 AI 语音转写");
      await sleep(300);
      continue;
    }
    const url = preferred.subtitle_url.startsWith("//")
      ? `https:${preferred.subtitle_url}`
      : preferred.subtitle_url;
    if (aid && !url.includes(`${aid}${cid}`)) {
      lastError = new Error("B站字幕接口返回了不匹配的字幕，正在重试…");
      await sleep(350);
      continue;
    }
    const text = await getHttpsText(url, cookie);
    const segments = normalizeSegments(parseBilibiliSubtitle(text));
    if (!segments.length) {
      lastError = new Error("B站字幕内容为空，请改用 AI 语音转写");
      await sleep(300);
      continue;
    }
    return {
      videoId: "",
      source: "bilibili",
      language: preferred.lan_doc || preferred.lan,
      model: "B站 AI 字幕",
      segments,
      createdAt: Date.now(),
    };
  }
  throw (
    lastError ||
    new Error("B站字幕接口暂时没有返回可用字幕，请稍后重试或改用 AI 语音转写")
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function getWbiMixin(cookie: string): Promise<string> {
  if (wbiCache && Date.now() < wbiCache.expiresAt) return wbiCache.mixin;
  const res = await getJsonHttps(`${BILI_API}/nav`, cookie);
  const wbi = (res.data as { wbi_img?: { img_url?: string; sub_url?: string } })?.wbi_img;
  const imgKey = wbi?.img_url?.split("/").pop()?.split(".")[0] || "";
  const subKey = wbi?.sub_url?.split("/").pop()?.split(".")[0] || "";
  if (!imgKey || !subKey) throw new Error("B站 WBI 签名参数缺失");
  const raw = imgKey + subKey;
  const mixin = WBI_MIXIN_TAB.map((i) => raw[i] || "").join("").slice(0, 32);
  wbiCache = { mixin, expiresAt: Date.now() + 10 * 60_000 };
  return mixin;
}

async function wbiSubtitleUrl(aid: number, cid: number, cookie: string): Promise<string> {
  const mixin = await getWbiMixin(cookie);
  const params: Record<string, string> = {
    aid: String(aid),
    cid: String(cid),
    wts: String(Math.floor(Date.now() / 1000)),
  };
  const query = Object.keys(params)
    .sort()
    .map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(params[key])}`)
    .join("&");
  const wRid = crypto.createHash("md5").update(query + mixin).digest("hex");
  return `https://api.bilibili.com/x/player/wbi/v2?${query}&w_rid=${wRid}`;
}

function getHttpsText(url: string, cookie = ""): Promise<string> {
  if (Platform.isMobile) {
    return requestUrl({
      url,
      headers: { ...BILI_HEADERS, ...(cookie ? { Cookie: cookie } : {}) },
      throw: false,
    }).then((res) => {
      if (res.status < 200 || res.status >= 300) {
        throw new Error(`B站字幕请求失败（HTTP ${res.status}）`);
      }
      return res.text;
    });
  }
  return new Promise((resolve, reject) => {
    let req: ReturnType<typeof https.get>;
    try {
      req = https.get(
        url,
        {
          headers: {
            ...BILI_HEADERS,
            ...(cookie ? { Cookie: cookie } : {}),
          },
        },
        (res) => {
          const status = res.statusCode || 0;
          if (status >= 300 && status < 400 && res.headers.location) {
            res.resume();
            const next = new URL(res.headers.location, url).toString();
            resolve(getHttpsText(next, cookie));
            return;
          }
          if (status < 200 || status >= 300) {
            res.resume();
            reject(new Error(`B站字幕请求失败（HTTP ${status}）`));
            return;
          }
          let text = "";
          res.setEncoding("utf8");
          res.on("data", (chunk: string) => {
            text += chunk;
          });
          res.on("end", () => resolve(text));
        },
      );
    } catch (err) {
      reject(err instanceof Error ? err : new Error(String(err)));
      return;
    }
    req.setTimeout(20000, () => {
      req.destroy(new Error("B站字幕请求超时"));
    });
    req.on("error", reject);
  });
}

async function getJsonHttps(
  url: string,
  cookie = "",
): Promise<{ code: number; message?: string; data: unknown }> {
  const text = await getHttpsText(url, cookie);
  let json: { code?: number; message?: string; data?: unknown };
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error("B站接口返回了非 JSON 响应，可能需要登录或该视频不可访问");
  }
  if (json.code !== 0) {
    throw new Error(`B站接口错误 ${json.code}：${json.message || "未知错误"}`);
  }
  return { code: 0, data: json.data };
}

async function getJson(url: string): Promise<{ code: number; message?: string; data: unknown }> {
  const res = await requestUrl({ url, headers: BILI_HEADERS, throw: false });
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`B站接口请求失败（HTTP ${res.status}）`);
  }
  let json: { code?: number; message?: string; data?: unknown };
  try {
    json = JSON.parse(res.text);
  } catch {
    throw new Error("B站接口返回了非 JSON 响应，可能需要登录或该视频不可访问");
  }
  if (json.code !== 0) {
    throw new Error(`B站接口错误 ${json.code}：${json.message || "未知错误"}`);
  }
  return { code: 0, data: json.data };
}
