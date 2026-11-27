import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { ASPECT_DIMENSIONS, type AspectRatio, type CaptionWord, type EffectsConfig, type HookConfig } from "../src/remotion/lib/types.ts";
import { groupCaptionsIntoBlocks } from "../src/remotion/lib/captions.ts";
import type { ClipSubtitleState, FramingMode, SceneItem, SegmentRange } from "../src/types/studio.ts";

const execFileAsync = promisify(execFile);

export const FONTS_DIR = path.resolve(process.cwd(), "public", "fonts");

export interface VideoProbeInfo {
  duration: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
}

export async function runFfmpeg(args: string[], timeoutMs = 300_000): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync("ffmpeg", ["-y", ...args], {
    timeout: timeoutMs,
    maxBuffer: 16 * 1024 * 1024,
  });
}

export async function probeVideo(filePath: string): Promise<VideoProbeInfo> {
  const { stdout } = await execFileAsync("ffprobe", [
    "-v", "quiet",
    "-print_format", "json",
    "-show_format",
    "-show_streams",
    filePath,
  ], { maxBuffer: 8 * 1024 * 1024 });

  const data = JSON.parse(stdout) as {
    format?: { duration?: string };
    streams?: Array<{
      codec_type?: string;
      width?: number;
      height?: number;
      r_frame_rate?: string;
      duration?: string;
    }>;
  };

  const vStream = data.streams?.find((s) => s.codec_type === "video");
  const aStream = data.streams?.find((s) => s.codec_type === "audio");

  let fps = 30;
  if (vStream?.r_frame_rate && vStream.r_frame_rate.includes("/")) {
    const [num, den] = vStream.r_frame_rate.split("/").map(Number);
    if (num > 0 && den > 0) fps = Math.min(60, Math.max(15, num / den));
  }

  const duration = Number.parseFloat(data.format?.duration || vStream?.duration || "0") || 0;
  return {
    duration,
    width: vStream?.width || 1280,
    height: vStream?.height || 720,
    fps: Math.round(fps * 100) / 100,
    hasAudio: Boolean(aStream),
  };
}

export async function extractAudioMp3(videoPath: string, outPath: string): Promise<boolean> {
  const info = await probeVideo(videoPath);
  if (!info.hasAudio) return false;
  await runFfmpeg([
    "-i", videoPath,
    "-vn",
    "-ac", "1",
    "-ar", "16000",
    "-b:a", "48k",
    outPath,
  ]);
  return true;
}

export async function extractSampleFrames(
  videoPath: string,
  outDir: string,
  duration: number,
  count = 8
): Promise<Array<{ timeSec: number; path: string }>> {
  await fs.mkdir(outDir, { recursive: true });
  const results: Array<{ timeSec: number; path: string }> = [];
  const safeDur = Math.max(1, duration);
  const actualCount = Math.min(count, Math.max(2, Math.floor(safeDur)));
  for (let i = 0; i < actualCount; i++) {
    const t = Math.max(0.1, Math.min(safeDur - 0.1, ((i + 0.5) / actualCount) * safeDur));
    const framePath = path.join(outDir, `sample_${i}.jpg`);
    await runFfmpeg([
      "-ss", t.toFixed(2),
      "-i", videoPath,
      "-frames:v", "1",
      "-vf", "scale=640:-2",
      "-q:v", "4",
      framePath,
    ]);
    results.push({ timeSec: Math.round(t * 100) / 100, path: framePath });
  }
  return results;
}

export async function detectScenesInRange(
  videoPath: string,
  startSec: number,
  endSec: number,
  outDir: string,
  prefix: string
): Promise<Array<{ index: number; start: number; end: number; thumbnailPath: string }>> {
  await fs.mkdir(outDir, { recursive: true });
  const clipDur = Math.max(0.5, endSec - startSec);
  const cuts: number[] = [0];

  try {
    const { stderr } = await execFileAsync("ffmpeg", [
      "-ss", startSec.toFixed(3),
      "-t", clipDur.toFixed(3),
      "-i", videoPath,
      "-vf", "select='gt(scene,0.28)',showinfo",
      "-f", "null",
      "-",
    ], { timeout: 60_000, maxBuffer: 8 * 1024 * 1024 });

    const regex = /pts_time:([0-9.]+)/g;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(stderr)) !== null) {
      const t = Number.parseFloat(match[1]);
      if (Number.isFinite(t) && t - cuts[cuts.length - 1] >= 1.5 && clipDur - t >= 1.0) {
        cuts.push(Math.round(t * 100) / 100);
      }
    }
  } catch {
    // Fallback to uniform scene segmentation
  }

  // Ensure scene blocks are digestible (max ~8s each for face re-centering)
  const refinedCuts: number[] = [0];
  for (let i = 1; i < cuts.length; i++) {
    let prev = refinedCuts[refinedCuts.length - 1];
    while (cuts[i] - prev > 10) {
      prev = Math.round((prev + 7.5) * 100) / 100;
      refinedCuts.push(prev);
    }
    refinedCuts.push(cuts[i]);
  }
  let tail = refinedCuts[refinedCuts.length - 1];
  while (clipDur - tail > 10 && refinedCuts.length < 8) {
    tail = Math.round((tail + 7.5) * 100) / 100;
    refinedCuts.push(tail);
  }
  const boundaries = [...refinedCuts.slice(0, 8), Math.round(clipDur * 100) / 100];

  const scenes: Array<{ index: number; start: number; end: number; thumbnailPath: string }> = [];
  for (let i = 0; i < boundaries.length - 1; i++) {
    const s = boundaries[i];
    const e = boundaries[i + 1];
    if (e - s < 0.25) continue;
    const mid = startSec + (s + e) / 2;
    const thumbPath = path.join(outDir, `${prefix}_scene_${scenes.length}.jpg`);
    await runFfmpeg([
      "-ss", mid.toFixed(3),
      "-i", videoPath,
      "-frames:v", "1",
      "-vf", "scale=720:-2",
      "-q:v", "3",
      thumbPath,
    ]);
    scenes.push({
      index: scenes.length,
      start: Math.round(s * 100) / 100,
      end: Math.round(e * 100) / 100,
      thumbnailPath: thumbPath,
    });
  }
  return scenes;
}

function escapeFilterPath(p: string): string {
  return p.replace(/\\/g, "/").replace(/:/g, "\\:").replace(/'/g, "\\'");
}

function buildCropExpr(origW: number, origH: number, targetAspect: AspectRatio, centerX: number): {
  cropW: number;
  cropH: number;
  cropX: number;
  cropY: number;
} {
  const { width: outW, height: outH } = ASPECT_DIMENSIONS[targetAspect];
  const targetRatio = outW / outH;
  const origRatio = origW / origH;

  let cropW = origW;
  let cropH = origH;
  if (origRatio > targetRatio) {
    cropH = origH;
    cropW = Math.round(origH * targetRatio);
  } else {
    cropW = origW;
    cropH = Math.round(origW / targetRatio);
  }
  cropW = Math.min(origW, Math.max(2, cropW - (cropW % 2)));
  cropH = Math.min(origH, Math.max(2, cropH - (cropH % 2)));

  const clampedCx = Math.max(0, Math.min(1, centerX));
  const maxX = Math.max(0, origW - cropW);
  const cropX = Math.round(Math.max(0, Math.min(maxX, clampedCx * origW - cropW / 2)));
  const cropY = Math.round(Math.max(0, (origH - cropH) / 2));

  return { cropW, cropH, cropX, cropY };
}

async function renderSingleSegmentWithFraming(opts: {
  sourcePath: string;
  startSec: number;
  endSec: number;
  outPath: string;
  aspectRatio: AspectRatio;
  framing: FramingMode;
  origW: number;
  origH: number;
  hasAudio: boolean;
  centerX?: number;
  split?: { top: { x: number }; bottom: { x: number } } | null;
}): Promise<void> {
  const {
    sourcePath, startSec, endSec, outPath, aspectRatio, framing,
    origW, origH, hasAudio, centerX = 0.5, split = null,
  } = opts;
  const { width: outW, height: outH } = ASPECT_DIMENSIONS[aspectRatio];
  const duration = Math.max(0.2, endSec - startSec);

  let filterComplex = "";
  if (framing === "split" || split) {
    const topX = split?.top?.x ?? 0.8;
    const bottomX = split?.bottom?.x ?? 0.45;
    const halfH = Math.round(outH / 2) - (Math.round(outH / 2) % 2);
    const halfRatio = outW / halfH;
    let cw = Math.round(origH * halfRatio);
    let ch = origH;
    if (cw > origW) {
      cw = origW;
      ch = Math.round(origW / halfRatio);
    }
    cw = Math.max(2, cw - (cw % 2));
    ch = Math.max(2, ch - (ch % 2));
    const maxX = Math.max(0, origW - cw);
    const tx = Math.round(Math.max(0, Math.min(maxX, topX * origW - cw / 2)));
    const bx = Math.round(Math.max(0, Math.min(maxX, bottomX * origW - cw / 2)));
    const cy = Math.round(Math.max(0, (origH - ch) / 2));

    filterComplex =
      `[0:v]split=2[topsrc][botsrc];` +
      `[topsrc]crop=${cw}:${ch}:${tx}:${cy},scale=${outW}:${halfH}:flags=lanczos[top];` +
      `[botsrc]crop=${cw}:${ch}:${bx}:${cy},scale=${outW}:${halfH}:flags=lanczos[bot];` +
      `[top][bot]vstack=inputs=2,setsar=1[v]`;
  } else if (framing === "full") {
    const fgH = Math.max(
      Math.round(outH * 0.46),
      Math.round((outW * origH) / Math.max(1, origW))
    );
    const evenFgH = fgH + (fgH % 2);
    filterComplex =
      `[0:v]split=2[bga][fga];` +
      `[bga]scale=${outW}:${outH}:force_original_aspect_ratio=increase,crop=${outW}:${outH},boxblur=20:5[bg];` +
      `[fga]scale=-2:${evenFgH},crop=w=min(iw\\,${outW}):h=min(ih\\,${outH})[fg];` +
      `[bg][fg]overlay=x=(W-w)/2:y=(H-h)/2,setsar=1[v]`;
  } else {
    // 'auto' or 'track'
    const { cropW, cropH, cropX, cropY } = buildCropExpr(origW, origH, aspectRatio, centerX);
    filterComplex = `[0:v]crop=${cropW}:${cropH}:${cropX}:${cropY},scale=${outW}:${outH}:flags=lanczos,setsar=1[v]`;
  }

  const args: string[] = [
    "-ss", startSec.toFixed(3),
    "-t", duration.toFixed(3),
    "-i", sourcePath,
    "-filter_complex", filterComplex,
    "-map", "[v]",
  ];

  if (hasAudio) {
    args.push("-map", "0:a?", "-c:a", "aac", "-b:a", "128k", "-ar", "48000", "-ac", "2");
  } else {
    args.push("-an");
  }

  args.push(
    "-c:v", "libx264",
    "-preset", "veryfast",
    "-crf", "20",
    "-pix_fmt", "yuv420p",
    "-r", "30",
    "-movflags", "+faststart",
    outPath
  );

  await runFfmpeg(args);
}

/**
 * Cuts and concatenates EDL segments and applies OpenShorts scene-level framing (track, split, or full).
 */
export async function buildRawClipFromSegments(opts: {
  sourcePath: string;
  segments: SegmentRange[];
  scenes: SceneItem[];
  framing: FramingMode;
  aspectRatio: AspectRatio;
  origW: number;
  origH: number;
  hasAudio: boolean;
  outPath: string;
  workDir: string;
}): Promise<void> {
  const { sourcePath, segments, scenes, framing, aspectRatio, origW, origH, hasAudio, outPath, workDir } = opts;
  await fs.mkdir(workDir, { recursive: true });

  const partPaths: string[] = [];
  let clipCursor = 0;

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const segDur = Math.max(0.25, seg.end - seg.start);

    // Sub-split segment against scene boundaries when in track/auto/split with multiple scenes
    const matchingScenes = scenes.filter((sc) => sc.end > clipCursor + 0.05 && sc.start < clipCursor + segDur - 0.05);
    if (matchingScenes.length > 1 && framing !== "full") {
      for (let j = 0; j < matchingScenes.length; j++) {
        const sc = matchingScenes[j];
        const localStart = Math.max(0, sc.start - clipCursor);
        const localEnd = Math.min(segDur, sc.end - clipCursor);
        if (localEnd - localStart < 0.15) continue;
        const partPath = path.join(workDir, `part_${i}_${j}.mp4`);
        await renderSingleSegmentWithFraming({
          sourcePath,
          startSec: seg.start + localStart,
          endSec: seg.start + localEnd,
          outPath: partPath,
          aspectRatio,
          framing: sc.split ? "split" : framing,
          origW,
          origH,
          hasAudio,
          centerX: sc.centerX,
          split: sc.split ?? null,
        });
        partPaths.push(partPath);
      }
    } else {
      const sc = matchingScenes[0] || scenes[0];
      const partPath = path.join(workDir, `part_${i}.mp4`);
      await renderSingleSegmentWithFraming({
        sourcePath,
        startSec: seg.start,
        endSec: seg.end,
        outPath: partPath,
        aspectRatio,
        framing: sc?.split ? "split" : framing,
        origW,
        origH,
        hasAudio,
        centerX: sc?.centerX ?? 0.5,
        split: sc?.split ?? null,
      });
      partPaths.push(partPath);
    }

    clipCursor += segDur;
  }

  if (partPaths.length === 1) {
    await fs.copyFile(partPaths[0], outPath);
    return;
  }

  const concatFile = path.join(workDir, "concat.txt");
  const concatLines = partPaths.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join("\n") + "\n";
  await fs.writeFile(concatFile, concatLines, "utf-8");

  await runFfmpeg([
    "-f", "concat",
    "-safe", "0",
    "-i", concatFile,
    "-c", "copy",
    "-movflags", "+faststart",
    outPath,
  ]);
}

function assTime(seconds: number): string {
  const clamped = Math.max(0, seconds);
  const h = Math.floor(clamped / 3600);
  const m = Math.floor((clamped % 3600) / 60);
  const s = Math.floor(clamped % 60);
  const cs = Math.floor((clamped - Math.floor(clamped)) * 100);
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(cs).padStart(2, "0")}`;
}

function hexToAssColor(hex: string, opacity = 1.0, fallback = "FFFFFF"): string {
  const clean = (hex || "").replace("#", "").trim();
  const valid = /^[0-9A-Fa-f]{6}$/.test(clean) ? clean : fallback;
  const r = valid.slice(0, 2);
  const g = valid.slice(2, 4);
  const b = valid.slice(4, 6);
  const alphaByte = Math.round((1 - Math.max(0, Math.min(1, opacity))) * 255);
  return `&H${alphaByte.toString(16).padStart(2, "0").toUpperCase()}${b}${g}${r}`;
}

function hexToAssInline(hex: string, fallback = "FFFFFF"): string {
  const clean = (hex || "").replace("#", "").trim();
  const valid = /^[0-9A-Fa-f]{6}$/.test(clean) ? clean : fallback;
  const r = valid.slice(0, 2);
  const g = valid.slice(2, 4);
  const b = valid.slice(4, 6);
  return `&H${b}${g}${r}&`;
}

function dimHexColor(hex: string, opacity: number, fallback = "FFFFFF"): string {
  const clean = (hex || "").replace("#", "").trim();
  const valid = /^[0-9A-Fa-f]{6}$/.test(clean) ? clean : fallback;
  const scale = 0.35 + 0.65 * Math.max(0, Math.min(1, opacity));
  const [r, g, b] = [0, 2, 4].map((idx) =>
    Math.round(Number.parseInt(valid.slice(idx, idx + 2), 16) * scale)
      .toString(16)
      .padStart(2, "0")
      .toUpperCase()
  );
  return `&H${b}${g}${r}&`;
}

function escapeAssText(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/\{/g, "\\{").replace(/\}/g, "\\}");
}

function mapAssFontName(fontName: string): string {
  if (fontName === "Montserrat ExtraBold") return "Montserrat ExtraBold";
  if (fontName === "Anton") return "Anton";
  return fontName || "Anton";
}

function wrapHookLines(text: string, maxCharsPerLine: number): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    if (!cur) {
      cur = w;
    } else if (cur.length + 1 + w.length <= maxCharsPerLine) {
      cur += ` ${w}`;
    } else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

/**
 * Generates an OpenShorts-compatible ASS subtitle + optional Hook overlay file for libass.
 */
export async function writeAssOverlayFile(opts: {
  outAssPath: string;
  width: number;
  height: number;
  subtitles: ClipSubtitleState | null;
  hook: HookConfig | null;
}): Promise<boolean> {
  const { outAssPath, width, height, subtitles, hook } = opts;
  const hasSubs = Boolean(subtitles?.enabled && subtitles.captions.length > 0);
  const hasHook = Boolean(hook && hook.text.trim().length > 0);
  if (!hasSubs && !hasHook) return false;

  const lines: string[] = [
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    "WrapStyle: 2",
    "ScaledBorderAndShadow: yes",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
  ];

  const events: string[] = [];

  if (hasSubs && subtitles) {
    const scaleFactor = Math.min(width, height) / 1080;
    const assFontSize = Math.round(subtitles.fontSize * 3.1 * scaleFactor);
    const alignment = subtitles.position === "top" ? 8 : subtitles.position === "middle" ? 5 : 2;
    const marginV = subtitles.position === "middle" ? 0 : Math.round(height * 0.1);
    const borderStyle = subtitles.bgOpacity > 0 ? 3 : 1;
    const primary =
      subtitles.style === "karaoke" && subtitles.baseOpacity < 1
        ? dimHexColor(subtitles.fontColor, subtitles.baseOpacity).replace(/&$/, "")
        : hexToAssColor(subtitles.fontColor, 1);
    const outlineCol =
      subtitles.bgOpacity > 0
        ? hexToAssColor(subtitles.bgColor, subtitles.bgOpacity, "000000")
        : hexToAssColor(subtitles.borderColor, 1, "000000");
    const backCol = hexToAssColor("#000000", subtitles.shadow > 0 ? 0.55 : 0.0, "000000");

    lines.push(
      `Style: Default,${mapAssFontName(subtitles.fontName)},${assFontSize},${primary},&H00FFFFFF,${outlineCol},${backCol},-1,0,0,0,100,100,0,0,${borderStyle},${subtitles.borderWidth * 1.5},${subtitles.shadow * 1.5},${alignment},40,40,${marginV},1`
    );

    const blocks = groupCaptionsIntoBlocks(
      subtitles.captions,
      subtitles.maxChars || 20,
      (subtitles.maxDuration || 1.4) * 1000
    );

    const activeHex = hexToAssInline(subtitles.highlightColor, "FFE500");

    for (const block of blocks) {
      if (subtitles.style === "classic" || subtitles.animation === "none") {
        const startS = block.startMs / 1000;
        const endS = block.endMs / 1000;
        if (endS <= startS) continue;
        const txt = escapeAssText(subtitles.uppercase ? block.text.toUpperCase() : block.text);
        events.push(`Dialogue: 0,${assTime(startS)},${assTime(endS)},Default,,0,0,0,,${txt}`);
        continue;
      }

      for (let i = 0; i < block.words.length; i++) {
        const w = block.words[i];
        const evStart = (i === 0 ? block.startMs : w.startMs) / 1000;
        const evEnd = (i < block.words.length - 1 ? block.words[i + 1].startMs : block.endMs) / 1000;
        if (evEnd <= evStart) continue;

        const parts: string[] = [];
        for (let j = 0; j < block.words.length; j++) {
          const other = block.words[j];
          const rawWord = subtitles.uppercase ? other.text.toUpperCase() : other.text;
          const escaped = escapeAssText(rawWord);

          if (j === i) {
            if (subtitles.effect === "pop") {
              parts.push(`{\\c${activeHex}\\fscx92\\fscy92\\t(0,90,\\fscx108\\fscy108)}${escaped}{\\r}`);
            } else if (subtitles.effect === "glow") {
              parts.push(`{\\c${activeHex}\\3c${activeHex}\\blur3}${escaped}{\\r}`);
            } else if (subtitles.effect === "box") {
              parts.push(`{\\c${activeHex}\\bord6}${escaped}{\\r}`);
            } else {
              parts.push(`{\\c${activeHex}}${escaped}{\\r}`);
            }
          } else if (subtitles.reveal && j > i) {
            parts.push(`{\\alpha&HFF&}${escaped}{\\r}`);
          } else {
            parts.push(escaped);
          }
        }
        events.push(`Dialogue: 0,${assTime(evStart)},${assTime(evEnd)},Default,,0,0,0,,${parts.join(" ")}`);
      }
    }
  }

  if (hasHook && hook) {
    const styleKey = hook.style || "pill";
    const sizeScale = hook.size === "S" ? 0.8 : hook.size === "L" ? 1.25 : 1.0;
    const hookFontSize = Math.round(width * 0.056 * sizeScale);
    const fontName =
      hook.font === "anton"
        ? "Anton"
        : hook.font === "montserrat"
        ? "Montserrat ExtraBold"
        : "Noto Serif Bold";

    let primary = "&H00000000";
    let outline = "&H00FFFFFF";
    let borderStyle = 3;
    let outlineSize = Math.round(14 * sizeScale);
    let shadowSize = 0;

    if (styleKey === "dark") {
      primary = "&H00FFFFFF";
      outline = "&H14121212";
    } else if (styleKey === "yellow") {
      primary = "&H00000000";
      outline = "&H0A00D6FF";
    } else if (styleKey === "red") {
      primary = "&H00FFFFFF";
      outline = "&H0A2626DC";
    } else if (styleKey === "outline") {
      primary = "&H00FFFFFF";
      outline = "&H00000000";
      borderStyle = 1;
      outlineSize = Math.round(5 * sizeScale);
    } else if (styleKey === "outline_yellow") {
      primary = "&H0000D6FF";
      outline = "&H00000000";
      borderStyle = 1;
      outlineSize = Math.round(5 * sizeScale);
    } else {
      // pill / classic
      primary = "&H00000000";
      outline = "&H05FFFFFF";
      shadowSize = styleKey === "classic" ? 3 : 0;
    }

    const posY =
      hook.position === "center"
        ? Math.round(height * 0.48)
        : hook.position === "bottom"
        ? Math.round(height * 0.72)
        : Math.round(height * 0.18);

    lines.push(
      `Style: Hook,${fontName},${hookFontSize},${primary},&H00FFFFFF,${outline},&H40000000,-1,0,0,0,100,100,0,0,${borderStyle},${outlineSize},${shadowSize},5,40,40,0,1`
    );

    const wrapped = wrapHookLines(hook.text, hook.size === "L" ? 20 : 24).map(escapeAssText).join("\\N");
    const fad = hook.entranceAnimation === "none" ? "" : "\\fad(180,250)";
    events.push(
      `Dialogue: 1,${assTime(0)},${assTime(hook.displayDurationSec)},Hook,,0,0,0,,{\\an5\\pos(${Math.round(width / 2)},${posY})${fad}}${wrapped}`
    );
  }

  lines.push(
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ...events
  );

  await fs.writeFile(outAssPath, "\uFEFF" + lines.join("\n") + "\n", "utf-8");
  return true;
}

export async function renderFinalClipVideo(opts: {
  rawVideoPath: string;
  outVideoPath: string;
  workDir: string;
  width: number;
  height: number;
  hasAudio: boolean;
  subtitles: ClipSubtitleState | null;
  hook: HookConfig | null;
  effects: EffectsConfig | null;
}): Promise<void> {
  const { rawVideoPath, outVideoPath, workDir, width, height, hasAudio, subtitles, hook, effects } = opts;
  await fs.mkdir(workDir, { recursive: true });

  const assPath = path.join(workDir, "overlay.ass");
  const hasOverlay = await writeAssOverlayFile({
    outAssPath: assPath,
    width,
    height,
    subtitles,
    hook,
  });

  const vfChain: string[] = [];

  // Apply color / zoom effects if defined
  const activeSeg = effects?.segments?.[0];
  if (activeSeg) {
    if (activeSeg.zoom > 1.01) {
      const z = Math.min(2.5, activeSeg.zoom);
      const cropW = Math.round(width / z);
      const cropH = Math.round(height / z);
      const x = Math.round(Math.max(0, Math.min(width - cropW, activeSeg.zoomCenterX * width - cropW / 2)));
      const y = Math.round(Math.max(0, Math.min(height - cropH, activeSeg.zoomCenterY * height - cropH / 2)));
      vfChain.push(`crop=${cropW}:${cropH}:${x}:${y},scale=${width}:${height}:flags=lanczos`);
    }
    const b = Number((activeSeg.brightness - 1).toFixed(3));
    const c = Number(activeSeg.contrast.toFixed(3));
    const s = Number(activeSeg.saturate.toFixed(3));
    if (Math.abs(b) > 0.01 || Math.abs(c - 1) > 0.01 || Math.abs(s - 1) > 0.01) {
      vfChain.push(`eq=brightness=${b}:contrast=${c}:saturation=${s}`);
    }
  }

  if (hasOverlay) {
    vfChain.push(`ass=filename='${escapeFilterPath(assPath)}':fontsdir='${escapeFilterPath(FONTS_DIR)}'`);
  }

  if (vfChain.length === 0) {
    await fs.copyFile(rawVideoPath, outVideoPath);
    return;
  }

  const args: string[] = [
    "-i", rawVideoPath,
    "-vf", vfChain.join(","),
    "-c:v", "libx264",
    "-preset", "veryfast",
    "-crf", "20",
    "-pix_fmt", "yuv420p",
  ];
  if (hasAudio) {
    args.push("-c:a", "copy");
  } else {
    args.push("-an");
  }
  args.push("-movflags", "+faststart", outVideoPath);

  await runFfmpeg(args);
}
