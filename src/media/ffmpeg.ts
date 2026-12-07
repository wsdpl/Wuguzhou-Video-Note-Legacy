import { childProcess, fs, os, path } from "../node";

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export function run(
  command: string,
  args: string[],
  options: { timeout?: number } = {},
): Promise<RunResult> {
  return new Promise((resolve) => {
    childProcess.execFile(
      command,
      args,
      {
        timeout: options.timeout ?? 0,
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: true,
        encoding: "utf8",
      },
      (error, stdout, stderr) => {
        const err = error as (Error & { code?: number | string }) | null;
        const code = err && typeof err.code === "number" ? err.code : err ? 1 : 0;
        resolve({ code, stdout: stdout || "", stderr: stderr || "" });
      },
    );
  });
}

function exists(file: string): boolean {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

async function findOnPath(name: string): Promise<string | null> {
  const commands: Array<[string, string[]]> =
    process.platform === "win32"
      ? [
          ["where", [name]],
          ["where", [`${name}.exe`]],
        ]
      : [["which", [name]]];
  for (const [cmd, args] of commands) {
    const res = await run(cmd, args, { timeout: 8000 });
    if (res.code === 0) {
      const first = res.stdout.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
      if (first && exists(first)) return first;
    }
  }
  return null;
}

export async function resolveFfmpeg(configured: string): Promise<string | null> {
  if (configured) {
    if (exists(configured)) return configured;
    const fromPath = await findOnPath(configured);
    if (fromPath) return fromPath;
  }
  return findOnPath("ffmpeg");
}

export async function resolveFfprobe(configuredFfmpeg: string): Promise<string | null> {
  if (configuredFfmpeg) {
    const dir = path.dirname(configuredFfmpeg);
    const candidate = path.join(dir, process.platform === "win32" ? "ffprobe.exe" : "ffprobe");
    if (exists(candidate)) return candidate;
  }
  return findOnPath("ffprobe");
}

export async function resolveYtdlp(configured: string): Promise<string | null> {
  if (configured) {
    if (exists(configured)) return configured;
    const fromPath = await findOnPath(configured);
    if (fromPath) return fromPath;
  }
  return findOnPath("yt-dlp");
}

export async function probeDuration(ffmpeg: string, file: string): Promise<number> {
  const ffprobe = await resolveFfprobe(ffmpeg);
  if (ffprobe) {
    const res = await run(ffprobe, [
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "default=nw=1:nk=1",
      file,
    ]);
    const value = parseFloat(res.stdout.trim());
    if (Number.isFinite(value) && value > 0) return value;
  }
  const res = await run(ffmpeg, ["-hide_banner", "-i", file]);
  const match = res.stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  if (match) {
    return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
  }
  return 0;
}

export interface ExtractOptions {
  input: string;
  output: string;
  start?: number;
  duration?: number;
  format?: "mp3" | "wav";
}

export async function extractAudio(ffmpeg: string, options: ExtractOptions): Promise<void> {
  const format = options.format || "mp3";
  const args = ["-hide_banner", "-loglevel", "error", "-y"];
  if (options.start && options.start > 0) args.push("-ss", String(options.start));
  args.push("-i", options.input);
  if (options.duration && options.duration > 0) args.push("-t", String(options.duration));
  args.push("-vn", "-ac", "1", "-ar", "16000");
  if (format === "wav") args.push("-c:a", "pcm_s16le");
  else args.push("-c:a", "libmp3lame", "-b:a", "64k");
  args.push(options.output);
  await fs.promises.mkdir(path.dirname(options.output), { recursive: true });
  const res = await run(ffmpeg, args);
  if (res.code !== 0) {
    throw new Error(`ffmpeg 抽取音轨失败：${(res.stderr || res.stdout).slice(0, 300)}`);
  }
  if (!exists(options.output)) throw new Error("ffmpeg 没有生成音频文件");
}

export async function tempDir(prefix = "video-note-"): Promise<string> {
  return fs.promises.mkdtemp(path.join(os.tmpdir(), prefix));
}

export async function removeDir(dir: string): Promise<void> {
  try {
    await fs.promises.rm(dir, { recursive: true, force: true });
  } catch {
    // ignore
  }
}
