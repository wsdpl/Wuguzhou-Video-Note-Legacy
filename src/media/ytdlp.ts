import { childProcess, fs, path } from "../node";
import { resolveYtdlp } from "./ffmpeg";

export interface DownloadProgress {
  percent: number;
  line: string;
}

export interface DownloadOptions {
  url: string;
  destDir: string;
  id: string;
  cookiesBrowser?: string;
  cookiesFile?: string;
  ffmpegPath?: string;
  onProgress?: (progress: DownloadProgress) => void;
}

export async function downloadVideo(
  configuredPath: string,
  options: DownloadOptions,
): Promise<string> {
  const ytdlp = await resolveYtdlp(configuredPath);
  if (!ytdlp) {
    throw new Error(
      "未找到 yt-dlp。请安装 yt-dlp 并在设置中填写可执行文件路径，才能缓存 B站视频用于截帧与识屏。",
    );
  }
  await fs.promises.mkdir(options.destDir, { recursive: true });
  const existing = await findOutput(options.destDir, options.id);
  if (existing) return existing;

  const outputTemplate = path.join(options.destDir, `${options.id}.%(ext)s`);
  const args = [
    "--no-playlist",
    "--no-warnings",
    "--newline",
    "--no-mtime",
    "--merge-output-format",
    "mp4",
    "-f",
    "bv*[height<=1080]+ba/b[height<=1080]/b",
    "-o",
    outputTemplate,
  ];
  if (options.cookiesFile) {
    args.push("--cookies", options.cookiesFile);
  } else if (options.cookiesBrowser) {
    args.push("--cookies-from-browser", options.cookiesBrowser);
  }
  if (options.ffmpegPath) {
    args.push("--ffmpeg-location", options.ffmpegPath);
  }
  args.push(options.url);

  await new Promise<void>((resolve, reject) => {
    const child = childProcess.spawn(ytdlp, args, {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    let stdoutTail = "";
    const onLine = (line: string) => {
      const percentMatch = line.match(/\[download\]\s+(\d+(?:\.\d+)?)%/);
      if (percentMatch) {
        options.onProgress?.({ percent: parseFloat(percentMatch[1]), line });
      } else if (/\[(Merger|ExtractAudio|VideoConvertor)\]/.test(line)) {
        options.onProgress?.({ percent: 99, line });
      }
    };
    const feed = (chunk: Buffer, isErr: boolean) => {
      const text = chunk.toString("utf8");
      if (isErr) stderr = (stderr + text).slice(-8000);
      else stdoutTail = (stdoutTail + text).slice(-8000);
      for (const line of text.split(/\r?\n/)) {
        if (line.trim()) onLine(line.trim());
      }
    };
    child.stdout?.on("data", (c: Buffer) => feed(c, false));
    child.stderr?.on("data", (c: Buffer) => feed(c, true));
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("yt-dlp 下载超时（30 分钟）"));
    }, 30 * 60 * 1000);
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(new Error(`无法启动 yt-dlp：${err.message}`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`yt-dlp 下载失败（退出码 ${code}）：${(stderr || stdoutTail).slice(-500)}`));
    });
  });

  const file = await findOutput(options.destDir, options.id);
  if (!file) throw new Error("yt-dlp 已结束，但没有找到下载文件");
  return file;
}

async function findOutput(dir: string, id: string): Promise<string | null> {
  let names: string[] = [];
  try {
    names = await fs.promises.readdir(dir);
  } catch {
    return null;
  }
  const candidates = names
    .filter((n) => n.startsWith(`${id}.`) && !n.endsWith(".part"))
    .map((n) => path.join(dir, n))
    .filter((p) => {
      try {
        return fs.statSync(p).isFile() && fs.statSync(p).size > 0;
      } catch {
        return false;
      }
    });
  if (!candidates.length) return null;
  candidates.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  return candidates[0];
}
