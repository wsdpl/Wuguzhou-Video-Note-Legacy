import { fs, https, isMobileRuntime } from "../node";
import type { VideoNoteSettings } from "../settings";

export interface BiliFavFolder {
  id: number;
  title: string;
  mediaCount: number;
  cover?: string;
}

export interface BiliFavVideo {
  bvid: string;
  title: string;
  cover?: string;
  duration: number;
  upper?: string;
}

interface BiliResponse<T> {
  code: number;
  message?: string;
  data?: T;
}

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36";

export function loadBilibiliCookies(settings: VideoNoteSettings): string {
  if (isMobileRuntime()) {
    throw new Error("B站收藏夹导入需要 cookies.txt 文件，仅在桌面端可用");
  }
  const file = settings.cookiesFile.trim();
  if (!file) {
    throw new Error("请先在设置 → B站与视频源里填写 cookies.txt 路径");
  }
  let text = "";
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    throw new Error(`读取不到 cookies 文件：${file}`);
  }
  const now = Math.floor(Date.now() / 1000);
  const pairs: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line || line.startsWith("#")) continue;
    const parts = line.split("\t");
    if (parts.length < 7) continue;
    const domain = parts[0];
    const expiry = Number(parts[4]) || 0;
    const name = parts[5];
    const value = parts[6];
    if (!domain.includes("bilibili.com") || !name || !value) continue;
    if (expiry && expiry < now) continue;
    pairs.push(`${name}=${value}`);
  }
  if (!pairs.some((p) => p.startsWith("SESSDATA="))) {
    throw new Error("cookies.txt 里没有有效的 B站 SESSDATA，请重新导出登录 Cookie");
  }
  return pairs.join("; ");
}

function getJson<T>(url: string, cookie: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        headers: {
          "User-Agent": UA,
          Referer: "https://space.bilibili.com/",
          Accept: "application/json, text/plain, */*",
          Cookie: cookie,
        },
        timeout: 20000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          try {
            const parsed = JSON.parse(text) as BiliResponse<T>;
            if (parsed.code !== 0) {
              reject(new Error(parsed.message || `B站接口错误 ${parsed.code}`));
              return;
            }
            resolve(parsed.data as T);
          } catch {
            reject(new Error(`B站接口返回了无法解析的内容（HTTP ${res.statusCode}）`));
          }
        });
      },
    );
    req.on("timeout", () => {
      req.destroy(new Error("请求 B站超时"));
    });
    req.on("error", reject);
  });
}

export async function fetchBiliNav(
  cookie: string,
): Promise<{ mid: number; uname: string; isLogin: boolean }> {
  const data = await getJson<{
    isLogin: boolean;
    mid: number;
    uname: string;
  }>("https://api.bilibili.com/x/web-interface/nav", cookie);
  if (!data?.isLogin || !data.mid) {
    throw new Error("B站登录已失效，请重新导出 cookies.txt");
  }
  return { mid: data.mid, uname: data.uname || "", isLogin: true };
}

export async function fetchBiliFavFolders(
  mid: number,
  cookie: string,
): Promise<BiliFavFolder[]> {
  const data = await getJson<{
    list?: Array<{ id: number; title: string; media_count: number; cover?: string }>;
  }>(
    `https://api.bilibili.com/x/v3/fav/folder/created/list-all?up_mid=${mid}`,
    cookie,
  );
  return (data?.list || []).map((item) => ({
    id: item.id,
    title: item.title,
    mediaCount: item.media_count || 0,
    cover: item.cover,
  }));
}

export async function fetchBiliFavVideos(
  mediaId: number,
  cookie: string,
): Promise<BiliFavVideo[]> {
  const videos: BiliFavVideo[] = [];
  const seen = new Set<string>();
  for (let page = 1; page <= 20; page += 1) {
    const data = await getJson<{
      medias?: Array<{
        bvid?: string;
        title?: string;
        cover?: string;
        duration?: number;
        upper?: { name?: string };
      }>;
      has_more?: boolean;
    }>(
      "https://api.bilibili.com/x/v3/fav/resource/list" +
        `?media_id=${mediaId}&pn=${page}&ps=20&platform=web&order=mtime&type=0&tid=0`,
      cookie,
    );
    const medias = data?.medias || [];
    for (const media of medias) {
      if (!media.bvid || !media.title || seen.has(media.bvid)) continue;
      seen.add(media.bvid);
      videos.push({
        bvid: media.bvid,
        title: media.title,
        cover: media.cover,
        duration: media.duration || 0,
        upper: media.upper?.name,
      });
    }
    if (!data?.has_more || !medias.length) break;
  }
  return videos;
}
