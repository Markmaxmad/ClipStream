import fs from "node:fs/promises";
import path from "node:path";
import { v4 as uuidv4 } from "uuid";
import { ASPECT_DIMENSIONS, type CaptionWord, type HookConfig } from "../src/remotion/lib/types.ts";
import {
  EFFECT_TO_ANIMATION,
  SUBTITLE_PRESETS,
  lineBudget,
  type ClipItem,
  type ClipSubtitleState,
  type JobConfig,
  type JobStage,
  type ProjectJob,
  type SceneItem,
  type SegmentRange,
  type TranscriptWord,
} from "../src/types/studio.ts";
import {
  buildRawClipFromSegments,
  detectScenesInRange,
  extractAudioMp3,
  extractSampleFrames,
  probeVideo,
  renderFinalClipVideo,
  runFfmpeg,
} from "./ffmpeg.ts";
import {
  analyzeScenesFaceTracking,
  selectViralClips,
  transcribeAudioWithWords,
  translateCaptions,
} from "./gemini.ts";
import { emitJobUpdate, jobQueue, renderQueue } from "./queue.ts";
import { validatePublicHttpUrl } from "./security.ts";
import { JOBS_DIR, getClip, getJob, saveJob, updateJob } from "./store.ts";

export function buildPresetSubtitleState(
  presetId: string,
  captions: CaptionWord[],
  language = "orig"
): ClipSubtitleState {
  const preset = SUBTITLE_PRESETS.find((p) => p.id === presetId) ?? SUBTITLE_PRESETS[0];
  const fontSize = preset.fontSize ?? 42;
  const maxChars = lineBudget(preset.fontName, fontSize, Boolean(preset.oneWord));
  return {
    enabled: captions.length > 0,
    language,
    captions,
    originalCaptions: captions,
    position: "bottom",
    fontSize,
    fontName: preset.fontName,
    fontColor: "#FFFFFF",
    highlightColor: preset.highlightColor,
    borderColor: "#000000",
    borderWidth: preset.borderWidth,
    bgColor: "#000000",
    bgOpacity: 0,
    animation: preset.style === "karaoke" ? (EFFECT_TO_ANIMATION[preset.effect] || "pop") : "none",
    style: preset.style,
    effect: preset.effect,
    baseOpacity: preset.baseOpacity,
    uppercase: preset.uppercase,
    reveal: Boolean(preset.reveal),
    shadow: preset.shadow ?? 0,
    oneWord: Boolean(preset.oneWord),
    presetId: preset.id,
    maxChars,
    maxDuration: 1.4,
  };
}

/**
 * Port of OpenShorts recut.py virtual_transcript: maps source transcript words
 * onto the concatenated EDL segment timeline.
 */
export function rebaseCaptionsForSegments(
  transcriptWords: TranscriptWord[],
  segments: SegmentRange[]
): CaptionWord[] {
  const out: CaptionWord[] = [];
  let offsetSec = 0;

  for (const seg of segments) {
    const segLen = Math.max(0, seg.end - seg.start);
    for (const w of transcriptWords) {
      if (w.e <= seg.start || w.s >= seg.end) continue;
      const clippedStart = Math.max(seg.start, w.s) - seg.start + offsetSec;
      const clippedEnd = Math.min(seg.end, w.e) - seg.start + offsetSec;
      if (clippedEnd <= clippedStart) continue;
      out.push({
        text: w.w,
        startMs: Math.round(clippedStart * 1000),
        endMs: Math.round(Math.max(clippedStart + 0.05, clippedEnd) * 1000),
      });
    }
    offsetSec += segLen;
  }

  return out;
}

async function setProgress(
  jobId: string,
  stage: JobStage,
  progress: number,
  message: string
): Promise<void> {
  const job = await updateJob(jobId, (j) => {
    j.stage = stage;
    j.progress = Math.max(0, Math.min(100, Math.round(progress)));
    j.message = message;
    j.status = stage === "completed" ? "completed" : stage === "failed" ? "failed" : "processing";
  });
  if (job) {
    emitJobUpdate(jobId, { type: "progress", job });
  }
}

async function downloadVideoFromUrl(rawUrl: string, destPath: string): Promise<void> {
  let validated = await validatePublicHttpUrl(rawUrl);

  if (validated.hostname.toLowerCase() === "github.com") {
    const match = /^\/([^/]+)\/([^/]+)\/(?:blob|raw)\/(.+)$/.exec(validated.pathname);
    if (match) {
      const rawGithubUrl = `https://raw.githubusercontent.com/${match[1]}/${match[2]}/${match[3]}`;
      validated = await validatePublicHttpUrl(rawGithubUrl);
    }
  }

  // Use ffmpeg directly for HLS (.m3u8) or direct media streams, else fetch with redirect/size check
  const lowerPath = validated.pathname.toLowerCase();
  if (lowerPath.endsWith(".m3u8")) {
    await runFfmpeg(["-i", validated.toString(), "-c", "copy", "-bsf:a", "aac_adtstoasc", destPath]);
    return;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 180_000);
  try {
    const resp = await fetch(validated.toString(), {
      signal: controller.signal,
      redirect: "follow",
      headers: { "User-Agent": "ClipStreamStudio/1.0" },
    });
    if (!resp.ok) {
      throw new Error(`Error al descargar enlace (HTTP ${resp.status}).`);
    }
    const contentType = (resp.headers.get("content-type") || "").toLowerCase();
    if (contentType.includes("text/html")) {
      throw new Error(
        "El enlace apunta a una página HTML en lugar de un archivo de video directo (.mp4, .webm, .mov o .m3u8). Sube el archivo o usa un enlace directo al stream."
      );
    }
    const arrayBuf = await resp.arrayBuffer();
    if (arrayBuf.byteLength < 1024) {
      throw new Error("El archivo descargado es demasiado pequeño o está vacío.");
    }
    await fs.writeFile(destPath, Buffer.from(arrayBuf));
  } finally {
    clearTimeout(timer);
  }
}

async function sendWebhookIfNeeded(webhookUrl: string | undefined, job: ProjectJob): Promise<void> {
  if (!webhookUrl) return;
  try {
    const validated = await validatePublicHttpUrl(webhookUrl);
    await fetch(validated.toString(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        event: job.status === "completed" ? "job.completed" : "job.failed",
        jobId: job.id,
        status: job.status,
        clipsCount: job.clips.length,
        error: job.error ?? null,
      }),
    });
  } catch {
    // Do not fail job if external webhook target is unreachable
  }
}

export function enqueueClipGenerationJob(opts: {
  jobId: string;
  name: string;
  sourceType: "upload" | "url";
  sourceName: string;
  sourcePath?: string;
  sourceUrl?: string;
  config: JobConfig;
  webhookUrl?: string;
}): Promise<ProjectJob> {
  const now = new Date().toISOString();
  const jobDir = path.join(JOBS_DIR, opts.jobId);
  const sourceFilename = "source.mp4";

  const initialJob: ProjectJob = {
    id: opts.jobId,
    name: opts.name,
    sourceType: opts.sourceType,
    sourceName: opts.sourceName,
    sourceUrl: opts.sourceUrl,
    sourceFile: sourceFilename,
    sourceStreamUrl: `/videos/${opts.jobId}/${sourceFilename}`,
    sourceDuration: 0,
    sourceWidth: 1920,
    sourceHeight: 1080,
    status: "queued",
    stage: "queued",
    progress: 2,
    message: "En cola de procesamiento...",
    config: opts.config,
    transcriptWords: [],
    clips: [],
    createdAt: now,
    updatedAt: now,
  };

  return saveJob(initialJob).then(() => {
    void jobQueue.run(async () => {
      try {
        await fs.mkdir(jobDir, { recursive: true });
        await fs.mkdir(path.join(jobDir, "clips"), { recursive: true });
        await fs.mkdir(path.join(jobDir, "scenes"), { recursive: true });

        const destSource = path.join(jobDir, sourceFilename);

        if (opts.sourceType === "url" && opts.sourceUrl) {
          await setProgress(opts.jobId, "downloading", 8, "Descargando video desde el enlace...");
          await downloadVideoFromUrl(opts.sourceUrl, destSource);
        } else if (opts.sourcePath) {
          await setProgress(opts.jobId, "downloading", 8, "Preparando video subido...");
          // Normalize or copy into isolated job workspace
          await fs.copyFile(opts.sourcePath, destSource);
        } else {
          throw new Error("No se proporcionó archivo ni enlace de video.");
        }

        await setProgress(opts.jobId, "probing", 15, "Analizando formato, resolución y pistas de audio...");
        const probe = await probeVideo(destSource);
        if (!probe.duration || probe.duration < 1) {
          throw new Error("El archivo de video no es válido o tiene duración 0.");
        }

        await updateJob(opts.jobId, (j) => {
          j.sourceDuration = probe.duration;
          j.sourceWidth = probe.width;
          j.sourceHeight = probe.height;
        });

        let transcriptWords: TranscriptWord[] = [];
        if (probe.hasAudio) {
          await setProgress(opts.jobId, "transcribing", 28, "Transcribiendo audio con marcas de tiempo palabra por palabra...");
          const audioPath = path.join(jobDir, "audio.mp3");
          const hasExtracted = await extractAudioMp3(destSource, audioPath);
          if (hasExtracted) {
            transcriptWords = await transcribeAudioWithWords(audioPath, probe.duration);
          }
        }

        await updateJob(opts.jobId, (j) => {
          j.transcriptWords = transcriptWords;
        });

        await setProgress(opts.jobId, "analyzing_moments", 45, "Detectando momentos virales e interesantes con IA...");
        const sampleFrames = await extractSampleFrames(
          destSource,
          path.join(jobDir, "samples"),
          probe.duration,
          8
        );

        const candidates = await selectViralClips({
          transcriptWords,
          sampleFrames,
          durationSec: probe.duration,
          durationPreset: opts.config.durationPreset,
          clipCount: opts.config.clipCount,
        });

        const totalCandidates = candidates.length;
        const generatedClips: ClipItem[] = [];
        const dims = ASPECT_DIMENSIONS[opts.config.aspectRatio];

        for (let i = 0; i < totalCandidates; i++) {
          const cand = candidates[i];
          const baseProgress = 52 + Math.round((i / totalCandidates) * 42);
          await setProgress(
            opts.jobId,
            "tracking_faces",
            baseProgress,
            `Analizando escenas y seguimiento facial del clip ${i + 1} de ${totalCandidates}...`
          );

          const detectedScenes = await detectScenesInRange(
            destSource,
            cand.start,
            cand.end,
            path.join(jobDir, "scenes"),
            `clip_${i}`
          );

          let trackingResults: Awaited<ReturnType<typeof analyzeScenesFaceTracking>> = [];
          try {
            trackingResults = await analyzeScenesFaceTracking(
              detectedScenes.map((s) => ({ index: s.index, thumbnailPath: s.thumbnailPath }))
            );
          } catch {
            trackingResults = [];
          }

          const scenes: SceneItem[] = detectedScenes.map((sc) => {
            const tr = trackingResults.find((t) => t.index === sc.index);
            const useSplit =
              opts.config.framingMode === "split" ||
              (opts.config.framingMode === "auto" && Boolean(tr?.hasSplitLayout));
            return {
              index: sc.index,
              start: sc.start,
              end: sc.end,
              centerX: tr?.centerX ?? 0.5,
              split: useSplit
                ? {
                    top: { x: tr?.topCenterX ?? 0.8 },
                    bottom: { x: tr?.bottomCenterX ?? 0.5 },
                  }
                : null,
              thumbnailUrl: `/videos/${opts.jobId}/scenes/${path.basename(sc.thumbnailPath)}`,
            };
          });

          await setProgress(
            opts.jobId,
            "cutting_clips",
            baseProgress + Math.round(20 / totalCandidates),
            `Renderizando y reencuadrando clip ${i + 1} de ${totalCandidates} (${opts.config.aspectRatio})...`
          );

          const segments: SegmentRange[] = [{ start: cand.start, end: cand.end }];
          const rawFilename = `clip_${i}_raw.mp4`;
          const finalFilename = `clip_${i}.mp4`;
          const rawPath = path.join(jobDir, rawFilename);
          const finalPath = path.join(jobDir, finalFilename);

          await buildRawClipFromSegments({
            sourcePath: destSource,
            segments,
            scenes,
            framing: opts.config.framingMode,
            aspectRatio: opts.config.aspectRatio,
            origW: probe.width,
            origH: probe.height,
            hasAudio: probe.hasAudio,
            outPath: rawPath,
            workDir: path.join(jobDir, "work", `clip_${i}`),
          });

          // Build captions & optional automatic translation
          let captions = rebaseCaptionsForSegments(transcriptWords, segments);
          let translatedFrom: string | undefined;
          let activeLang = opts.config.sourceLanguage || "orig";

          if (captions.length > 0 && opts.config.translateTo && opts.config.translateTo !== "none") {
            await setProgress(
              opts.jobId,
              "subtitling",
              baseProgress + Math.round(30 / totalCandidates),
              `Traduciendo subtítulos automáticamente para el clip ${i + 1}...`
            );
            translatedFrom = activeLang;
            activeLang = opts.config.translateTo;
            captions = await translateCaptions(captions, opts.config.translateTo);
          }

          const subtitleState = buildPresetSubtitleState(
            opts.config.subtitlePreset,
            captions,
            activeLang
          );
          if (translatedFrom) subtitleState.translatedFrom = translatedFrom;

          const hookConfig: HookConfig | null = opts.config.autoHook
            ? {
                text: cand.hookSuggestion,
                position: "top",
                size: "M",
                style: "pill",
                font: "montserrat",
                entranceAnimation: "spring",
                displayDurationSec: Math.min(5, Math.max(2, cand.end - cand.start)),
              }
            : null;

          await renderFinalClipVideo({
            rawVideoPath: rawPath,
            outVideoPath: finalPath,
            workDir: path.join(jobDir, "work", `clip_${i}_burn`),
            width: dims.width,
            height: dims.height,
            hasAudio: probe.hasAudio,
            subtitles: subtitleState,
            hook: hookConfig,
            effects: null,
          });

          const clipItem: ClipItem = {
            id: uuidv4(),
            index: i,
            title: cand.title,
            reason: cand.reason,
            predictedScore: cand.predictedScore,
            duration: Math.round((cand.end - cand.start) * 100) / 100,
            aspectRatio: opts.config.aspectRatio,
            framing: opts.config.framingMode,
            currentFile: finalFilename,
            rawFile: rawFilename,
            videoUrl: `/videos/${opts.jobId}/${finalFilename}?t=${Date.now()}`,
            rawVideoUrl: `/videos/${opts.jobId}/${rawFilename}?t=${Date.now()}`,
            segments,
            canonical: { start: cand.start, end: cand.end },
            transcriptWords,
            subtitles: subtitleState,
            hook: hookConfig,
            effects: null,
            scenes,
            updatedAt: new Date().toISOString(),
          };
          generatedClips.push(clipItem);
        }

        const finished = await updateJob(opts.jobId, (j) => {
          j.clips = generatedClips;
          j.status = "completed";
          j.stage = "completed";
          j.progress = 100;
          j.message = `${generatedClips.length} clip${generatedClips.length === 1 ? "" : "s"} generados correctamente`;
        });
        if (finished) {
          emitJobUpdate(opts.jobId, { type: "completed", job: finished });
          await sendWebhookIfNeeded(opts.webhookUrl, finished);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Error inesperado procesando el video";
        const failed = await updateJob(opts.jobId, (j) => {
          j.status = "failed";
          j.stage = "failed";
          j.error = msg;
          j.message = msg;
        });
        if (failed) {
          emitJobUpdate(opts.jobId, { type: "failed", job: failed });
          await sendWebhookIfNeeded(opts.webhookUrl, failed);
        }
      }
    });

    return initialJob;
  });
}

/**
 * Re-renders a clip through the bounded render queue (supports concurrent multi-user edits safely).
 */
export async function rerenderClipFinalLayer(jobId: string, clipIndex: number): Promise<ClipItem> {
  return renderQueue.run(async () => {
    const found = getClip(jobId, clipIndex);
    if (!found) throw new Error("Clip no encontrado");
    const { job, clip } = found;
    const jobDir = path.join(JOBS_DIR, jobId);
    const rawPath = path.join(jobDir, clip.rawFile);
    const versionedName = `clip_${clipIndex}_v${Date.now()}.mp4`;
    const outPath = path.join(jobDir, versionedName);
    const probe = await probeVideo(rawPath);
    const dims = ASPECT_DIMENSIONS[clip.aspectRatio];

    await renderFinalClipVideo({
      rawVideoPath: rawPath,
      outVideoPath: outPath,
      workDir: path.join(jobDir, "work", `burn_${clipIndex}_${Date.now()}`),
      width: dims.width,
      height: dims.height,
      hasAudio: probe.hasAudio,
      subtitles: clip.subtitles,
      hook: clip.hook,
      effects: clip.effects,
    });

    const prevFile = clip.currentFile;
    let updatedClip: ClipItem | undefined;
    await updateJob(jobId, (j) => {
      const target = j.clips.find((c) => c.index === clipIndex);
      if (!target) return;
      target.currentFile = versionedName;
      target.videoUrl = `/videos/${jobId}/${versionedName}`;
      target.updatedAt = new Date().toISOString();
      updatedClip = target;
    });

    if (prevFile && prevFile !== clip.rawFile && prevFile !== versionedName) {
      await fs.rm(path.join(jobDir, prevFile), { force: true }).catch(() => {});
    }
    if (!updatedClip) throw new Error("Error actualizando clip");
    return updatedClip;
  });
}
