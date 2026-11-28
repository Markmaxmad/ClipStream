import "dotenv/config";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import express from "express";
import multer from "multer";
import { v4 as uuidv4 } from "uuid";
import {
  ASPECT_DIMENSIONS,
  effectsConfigSchema,
  hookConfigSchema,
  type AspectRatio,
} from "./src/remotion/lib/types.ts";
import type { ClipSubtitleState, FramingMode, JobConfig, SceneItem, SegmentRange } from "./src/types/studio.ts";
import { buildRawClipFromSegments, detectScenesInRange, probeVideo } from "./server/ffmpeg.ts";
import { analyzeScenesFaceTracking, translateCaptions } from "./server/gemini.ts";
import { buildOpenApiSpec } from "./server/openapi.ts";
import { enqueueClipGenerationJob, rebaseCaptionsForSegments, rerenderClipFinalLayer } from "./server/pipeline.ts";
import { jobEvents, jobQueue, renderQueue } from "./server/queue.ts";
import { assertSafeFilename, assertSafeId, externalApiAuth, resolveConfinedPath, validatePublicHttpUrl } from "./server/security.ts";
import {
  JOBS_DIR,
  UPLOADS_DIR,
  deleteJob,
  getClip,
  getJob,
  getUpload,
  initStore,
  listJobs,
  saveUpload,
  updateJob,
} from "./server/store.ts";

const execFileAsync = promisify(execFile);

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === "production";

async function bootstrap() {
  await initStore();

  const app = express();
  app.set("trust proxy", true);
  app.use(express.json({ limit: "10mb" }));

  // Secure upload storage with unique UUID filenames
  const storage = multer.diskStorage({
    destination: async (_req, _file, cb) => {
      await fs.mkdir(UPLOADS_DIR, { recursive: true });
      cb(null, UPLOADS_DIR);
    },
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname || ".mp4").toLowerCase();
      const safeExt = [".mp4", ".mov", ".webm", ".mkv", ".m4v"].includes(ext) ? ext : ".mp4";
      cb(null, `${uuidv4()}${safeExt}`);
    },
  });

  const upload = multer({
    storage,
    limits: { fileSize: 1500 * 1024 * 1024 },
  });

  // Health & readiness probes for cloud deployment
  app.get("/health", (_req, res) => {
    res.json({
      status: "ok",
      queues: {
        jobs: jobQueue.stats,
        renders: renderQueue.stats,
      },
    });
  });

  app.get("/health/ready", async (_req, res) => {
    try {
      await execFileAsync("ffmpeg", ["-version"]);
      await execFileAsync("ffprobe", ["-version"]);
      res.json({ ready: true, ffmpeg: true, ffprobe: true });
    } catch {
      res.status(503).json({ ready: false, error: "FFmpeg no disponible" });
    }
  });

  // Confined media serving with HTTP Range support (206 Partial Content for scrubbing & Remotion Player)
  app.get("/videos/:jobId/:sub1/:sub2?", async (req, res) => {
    try {
      const jobId = assertSafeId(req.params.jobId, "jobId");
      const sub1 = assertSafeFilename(req.params.sub1);
      const segments = req.params.sub2 ? [jobId, sub1, assertSafeFilename(req.params.sub2)] : [jobId, sub1];
      const filePath = resolveConfinedPath(JOBS_DIR, ...segments);
      await fs.access(filePath);
      res.sendFile(filePath, {
        headers: {
          "Accept-Ranges": "bytes",
          "Cache-Control": "no-cache",
        },
      });
    } catch {
      res.status(404).json({ error: "Archivo multimedia no encontrado" });
    }
  });

  // Upload endpoint
  app.post("/api/uploads", upload.single("file"), async (req, res) => {
    try {
      if (!req.file) {
        res.status(400).json({ error: "No se recibió ningún archivo de video." });
        return;
      }
      const uploadId = uuidv4();
      await saveUpload({
        id: uploadId,
        filename: req.file.filename,
        originalName: req.file.originalname || "video.mp4",
        filePath: req.file.path,
        sizeBytes: req.file.size,
        createdAt: new Date().toISOString(),
      });
      res.status(201).json({
        uploadId,
        originalName: req.file.originalname,
        sizeBytes: req.file.size,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "Error subiendo archivo" });
    }
  });

  // Start AI clip generation job
  app.post("/api/process", async (req, res) => {
    try {
      const {
        uploadId,
        url,
        projectName,
        durationPreset = "30-60",
        clipCount = 3,
        aspectRatio = "9:16",
        framingMode = "auto",
        subtitlePreset = "default",
        sourceLanguage = "es",
        translateTo = "none",
        autoHook = true,
        webhookUrl,
      } = req.body as {
        uploadId?: string;
        url?: string;
        projectName?: string;
        durationPreset?: JobConfig["durationPreset"];
        clipCount?: number;
        aspectRatio?: AspectRatio;
        framingMode?: FramingMode;
        subtitlePreset?: string;
        sourceLanguage?: string;
        translateTo?: string;
        autoHook?: boolean;
        webhookUrl?: string;
      };

      const validAspect: AspectRatio = aspectRatio in ASPECT_DIMENSIONS ? aspectRatio : "9:16";
      const validFraming: FramingMode = ["auto", "track", "full", "split"].includes(framingMode)
        ? framingMode
        : "auto";
      const count = Math.max(1, Math.min(12, Number(clipCount) || 3));

      const config: JobConfig = {
        durationPreset: ["15-30", "30-60", "60-90", "auto"].includes(durationPreset) ? durationPreset : "30-60",
        clipCount: count,
        aspectRatio: validAspect,
        framingMode: validFraming,
        subtitlePreset: String(subtitlePreset || "default"),
        sourceLanguage: String(sourceLanguage || "es"),
        translateTo: String(translateTo || "none"),
        autoHook: Boolean(autoHook),
      };

      const jobId = uuidv4();

      if (uploadId) {
        const up = getUpload(assertSafeId(uploadId, "uploadId"));
        if (!up) {
          res.status(404).json({ error: "El video subido no existe o expiró." });
          return;
        }
        const job = await enqueueClipGenerationJob({
          jobId,
          name: (projectName || up.originalName.replace(/\.[^.]+$/, "") || "Proyecto Stream").slice(0, 80),
          sourceType: "upload",
          sourceName: up.originalName,
          sourcePath: up.filePath,
          config,
          webhookUrl,
        });
        res.status(202).json({ job });
        return;
      }

      if (url && url.trim()) {
        const parsed = await validatePublicHttpUrl(url);
        const fallbackName = parsed.pathname.split("/").pop() || parsed.hostname;
        const job = await enqueueClipGenerationJob({
          jobId,
          name: (projectName || fallbackName || "Stream Remoto").slice(0, 80),
          sourceType: "url",
          sourceName: parsed.toString(),
          sourceUrl: parsed.toString(),
          config,
          webhookUrl,
        });
        res.status(202).json({ job });
        return;
      }

      res.status(400).json({ error: "Debes subir un video o introducir un enlace compatible." });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Error iniciando análisis" });
    }
  });

  // Jobs / Projects CRUD
  app.get("/api/jobs", (_req, res) => {
    res.json({ jobs: listJobs() });
  });

  app.get("/api/jobs/:jobId", (req, res) => {
    try {
      const jobId = assertSafeId(req.params.jobId, "jobId");
      const job = getJob(jobId);
      if (!job) {
        res.status(404).json({ error: "Proyecto no encontrado" });
        return;
      }
      res.json({ job });
    } catch {
      res.status(400).json({ error: "ID inválido" });
    }
  });

  app.patch("/api/jobs/:jobId", async (req, res) => {
    try {
      const jobId = assertSafeId(req.params.jobId, "jobId");
      const name = typeof req.body?.name === "string" ? req.body.name.trim().slice(0, 80) : "";
      if (!name) {
        res.status(400).json({ error: "Nombre inválido" });
        return;
      }
      const updated = await updateJob(jobId, (j) => {
        j.name = name;
      });
      if (!updated) {
        res.status(404).json({ error: "Proyecto no encontrado" });
        return;
      }
      res.json({ job: updated });
    } catch {
      res.status(400).json({ error: "Error actualizando proyecto" });
    }
  });

  app.delete("/api/jobs/:jobId", async (req, res) => {
    try {
      const jobId = assertSafeId(req.params.jobId, "jobId");
      const ok = await deleteJob(jobId);
      if (!ok) {
        res.status(404).json({ error: "Proyecto no encontrado" });
        return;
      }
      res.json({ deleted: true });
    } catch {
      res.status(400).json({ error: "ID inválido" });
    }
  });

  // SSE stream for real-time job progress
  app.get("/api/jobs/:jobId/events", (req, res) => {
    try {
      const jobId = assertSafeId(req.params.jobId, "jobId");
      const job = getJob(jobId);
      res.setHeader("Content-Type", "text/event-stream");
      res.setHeader("Cache-Control", "no-cache");
      res.setHeader("Connection", "keep-alive");

      if (job) {
        res.write(`data: ${JSON.stringify({ type: "snapshot", job })}\n\n`);
      }

      const listener = (payload: unknown) => {
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
      };
      jobEvents.on(`job:${jobId}`, listener);

      req.on("close", () => {
        jobEvents.off(`job:${jobId}`, listener);
      });
    } catch {
      res.status(400).end();
    }
  });

  // Delete single clip
  app.delete("/api/clip/:jobId/:clipIndex", async (req, res) => {
    try {
      const jobId = assertSafeId(req.params.jobId, "jobId");
      const clipIndex = Number.parseInt(req.params.clipIndex, 10);
      const updated = await updateJob(jobId, (j) => {
        j.clips = j.clips.filter((c) => c.index !== clipIndex);
      });
      if (!updated) {
        res.status(404).json({ error: "Proyecto no encontrado" });
        return;
      }
      res.json({ job: updated });
    } catch {
      res.status(400).json({ error: "Error eliminando clip" });
    }
  });

  // OpenShorts ClipEditor EDL endpoint
  app.get("/api/clip/:jobId/:clipIndex/edl", (req, res) => {
    try {
      const jobId = assertSafeId(req.params.jobId, "jobId");
      const clipIndex = Number.parseInt(req.params.clipIndex, 10);
      const found = getClip(jobId, clipIndex);
      if (!found) {
        res.status(404).json({ error: "Clip no encontrado" });
        return;
      }
      const { job, clip } = found;
      res.json({
        segments: clip.segments,
        canonical: clip.canonical,
        framing: clip.framing,
        aspect_ratio: clip.aspectRatio,
        current_file: clip.currentFile,
        video_url: clip.videoUrl,
        source: {
          available: true,
          url: job.sourceStreamUrl,
          duration: job.sourceDuration,
          duration_estimated: false,
        },
        words: job.transcriptWords,
        limits: {
          max_total_seconds: 180,
          max_segments: 12,
        },
      });
    } catch {
      res.status(400).json({ error: "Error cargando EDL" });
    }
  });

  // OpenShorts ClipEditor multi-segment recut & concat
  app.post("/api/clip/rerender", async (req, res) => {
    try {
      const {
        job_id,
        clip_index,
        segments,
        framing = "auto",
        reapply_captions = true,
      } = req.body as {
        job_id: string;
        clip_index: number;
        segments: SegmentRange[];
        framing?: FramingMode;
        reapply_captions?: boolean;
      };

      const jobId = assertSafeId(String(job_id || ""), "job_id");
      const clipIndex = Number(clip_index);
      if (!Array.isArray(segments) || segments.length === 0 || segments.length > 12) {
        res.status(400).json({ error: "Segmentos inválidos (entre 1 y 12)" });
        return;
      }

      const found = getClip(jobId, clipIndex);
      if (!found) {
        res.status(404).json({ error: "Clip no encontrado" });
        return;
      }

      const { job, clip } = found;
      const cleanSegs: SegmentRange[] = segments.map((s) => ({
        start: Math.max(0, Math.min(job.sourceDuration, Number(s.start) || 0)),
        end: Math.max(0.5, Math.min(job.sourceDuration, Number(s.end) || 1)),
      }));
      for (const s of cleanSegs) {
        if (s.end - s.start < 0.4) {
          res.status(400).json({ error: "Cada segmento debe durar al menos 0.4s" });
          return;
        }
      }

      const updatedClip = await renderQueue.run(async () => {
        const jobDir = path.join(JOBS_DIR, jobId);
        const sourcePath = path.join(jobDir, job.sourceFile);
        const probe = await probeVideo(sourcePath);

        const rawPath = path.join(jobDir, clip.rawFile);
        await buildRawClipFromSegments({
          sourcePath,
          segments: cleanSegs,
          scenes: clip.scenes,
          framing,
          aspectRatio: clip.aspectRatio,
          origW: probe.width,
          origH: probe.height,
          hasAudio: probe.hasAudio,
          outPath: rawPath,
          workDir: path.join(jobDir, "work", `recut_${clipIndex}_${Date.now()}`),
        });

        const totalDur = cleanSegs.reduce((acc, s) => acc + (s.end - s.start), 0);
        const newCaptions = rebaseCaptionsForSegments(job.transcriptWords, cleanSegs);

        await updateJob(jobId, (j) => {
          const target = j.clips.find((c) => c.index === clipIndex);
          if (!target) return;
          target.segments = cleanSegs;
          target.framing = framing;
          target.duration = Math.round(totalDur * 100) / 100;
          target.rawVideoUrl = `/videos/${jobId}/${target.rawFile}?t=${Date.now()}`;
          if (reapply_captions) {
            target.subtitles.captions = newCaptions;
            target.subtitles.originalCaptions = newCaptions;
            target.subtitles.enabled = newCaptions.length > 0;
          } else {
            target.subtitles.enabled = false;
          }
        });

        return rerenderClipFinalLayer(jobId, clipIndex);
      });

      res.json({
        clip: updatedClip,
        video_url: updatedClip.videoUrl,
        segments: updatedClip.segments,
        framing: updatedClip.framing,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "Error re-renderizando clip" });
    }
  });

  // OpenShorts ReframeEditor scenes endpoint
  app.get("/api/clip/:jobId/:clipIndex/scenes", async (req, res) => {
    try {
      const jobId = assertSafeId(req.params.jobId, "jobId");
      const clipIndex = Number.parseInt(req.params.clipIndex, 10);
      const found = getClip(jobId, clipIndex);
      if (!found) {
        res.status(404).json({ error: "Clip no encontrado" });
        return;
      }
      const { job, clip } = found;
      const dims = ASPECT_DIMENSIONS[clip.aspectRatio];
      const origRatio = job.sourceWidth / Math.max(1, job.sourceHeight);
      const targetRatio = dims.width / dims.height;
      const widthFraction = Math.min(1, targetRatio / Math.max(0.1, origRatio));

      res.json({
        scenes: clip.scenes,
        aspectRatio: clip.aspectRatio,
        widthFraction,
        previewUrl: job.sourceStreamUrl,
        sourceWidth: job.sourceWidth,
        sourceHeight: job.sourceHeight,
      });
    } catch {
      res.status(400).json({ error: "Error cargando escenas" });
    }
  });

  // OpenShorts ReframeEditor apply manual overrides / aspect ratio / split-screen
  app.post("/api/clip/reframe", async (req, res) => {
    try {
      const {
        job_id,
        clip_index,
        aspect_ratio,
        framing,
        scenes,
        auto_track = false,
      } = req.body as {
        job_id: string;
        clip_index: number;
        aspect_ratio?: AspectRatio;
        framing?: FramingMode;
        scenes?: SceneItem[];
        auto_track?: boolean;
      };

      const jobId = assertSafeId(String(job_id || ""), "job_id");
      const clipIndex = Number(clip_index);
      const found = getClip(jobId, clipIndex);
      if (!found) {
        res.status(404).json({ error: "Clip no encontrado" });
        return;
      }

      const { job, clip } = found;
      const nextAspect: AspectRatio =
        aspect_ratio && aspect_ratio in ASPECT_DIMENSIONS ? aspect_ratio : clip.aspectRatio;
      const nextFraming: FramingMode =
        framing && ["auto", "track", "full", "split"].includes(framing) ? framing : clip.framing;

      let nextScenes: SceneItem[] = Array.isArray(scenes) && scenes.length ? scenes : clip.scenes;

      const updatedClip = await renderQueue.run(async () => {
        const jobDir = path.join(JOBS_DIR, jobId);
        const sourcePath = path.join(jobDir, job.sourceFile);
        const probe = await probeVideo(sourcePath);

        if (auto_track) {
          const detected = await detectScenesInRange(
            sourcePath,
            clip.segments[0]?.start ?? 0,
            clip.segments[clip.segments.length - 1]?.end ?? job.sourceDuration,
            path.join(jobDir, "scenes"),
            `clip_${clipIndex}_retrack`
          );
          const tracked = await analyzeScenesFaceTracking(
            detected.map((d) => ({ index: d.index, thumbnailPath: d.thumbnailPath }))
          ).catch(() => []);

          nextScenes = detected.map((d) => {
            const tr = tracked.find((t) => t.index === d.index);
            return {
              index: d.index,
              start: d.start,
              end: d.end,
              centerX: tr?.centerX ?? 0.5,
              split:
                nextFraming === "split" || (nextFraming === "auto" && tr?.hasSplitLayout)
                  ? { top: { x: tr?.topCenterX ?? 0.8 }, bottom: { x: tr?.bottomCenterX ?? 0.5 } }
                  : null,
              thumbnailUrl: `/videos/${jobId}/scenes/${path.basename(d.thumbnailPath)}`,
            };
          });
        }

        const rawPath = path.join(jobDir, clip.rawFile);
        await buildRawClipFromSegments({
          sourcePath,
          segments: clip.segments,
          scenes: nextScenes,
          framing: nextFraming,
          aspectRatio: nextAspect,
          origW: probe.width,
          origH: probe.height,
          hasAudio: probe.hasAudio,
          outPath: rawPath,
          workDir: path.join(jobDir, "work", `reframe_${clipIndex}_${Date.now()}`),
        });

        await updateJob(jobId, (j) => {
          const target = j.clips.find((c) => c.index === clipIndex);
          if (!target) return;
          target.aspectRatio = nextAspect;
          target.framing = nextFraming;
          target.scenes = nextScenes;
          target.rawVideoUrl = `/videos/${jobId}/${target.rawFile}?t=${Date.now()}`;
        });

        return rerenderClipFinalLayer(jobId, clipIndex);
      });

      res.json({ clip: updatedClip });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "Error aplicando reencuadre" });
    }
  });

  // OpenShorts SubtitleModal transcript endpoint
  app.get("/api/clip/:jobId/:clipIndex/transcript", (req, res) => {
    try {
      const jobId = assertSafeId(req.params.jobId, "jobId");
      const clipIndex = Number.parseInt(req.params.clipIndex, 10);
      const found = getClip(jobId, clipIndex);
      if (!found) {
        res.status(404).json({ error: "Clip no encontrado" });
        return;
      }
      const { clip } = found;
      res.json({
        captions: clip.subtitles.captions,
        originalCaptions: clip.subtitles.originalCaptions,
        durationSec: clip.duration,
        subtitles: clip.subtitles,
      });
    } catch {
      res.status(400).json({ error: "Error cargando transcripción" });
    }
  });

  // OpenShorts SubtitleModal apply & burn
  app.post("/api/subtitle", async (req, res) => {
    try {
      const { job_id, clip_index, subtitles } = req.body as {
        job_id: string;
        clip_index: number;
        subtitles: ClipSubtitleState;
      };
      const jobId = assertSafeId(String(job_id || ""), "job_id");
      const clipIndex = Number(clip_index);

      await updateJob(jobId, (j) => {
        const target = j.clips.find((c) => c.index === clipIndex);
        if (!target) return;
        target.subtitles = {
          ...target.subtitles,
          ...subtitles,
          enabled: true,
        };
      });

      const updatedClip = await rerenderClipFinalLayer(jobId, clipIndex);
      res.json({ clip: updatedClip });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "Error aplicando subtítulos" });
    }
  });

  // Apply subtitle style to all clips in project
  app.post("/api/subtitle/apply-all", async (req, res) => {
    try {
      const { job_id, stylePatch } = req.body as {
        job_id: string;
        stylePatch: Partial<ClipSubtitleState>;
      };
      const jobId = assertSafeId(String(job_id || ""), "job_id");
      const job = getJob(jobId);
      if (!job) {
        res.status(404).json({ error: "Proyecto no encontrado" });
        return;
      }

      for (const c of job.clips) {
        await updateJob(jobId, (j) => {
          const target = j.clips.find((item) => item.index === c.index);
          if (!target) return;
          const keepCaptions = target.subtitles.captions;
          const keepOriginal = target.subtitles.originalCaptions;
          const keepLang = target.subtitles.language;
          target.subtitles = {
            ...target.subtitles,
            ...stylePatch,
            captions: keepCaptions,
            originalCaptions: keepOriginal,
            language: keepLang,
            enabled: keepCaptions.length > 0,
          };
        });
        await rerenderClipFinalLayer(jobId, c.index);
      }

      res.json({ job: getJob(jobId) });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "Error aplicando estilo a todos los clips" });
    }
  });

  app.post("/api/subtitle/remove", async (req, res) => {
    try {
      const { job_id, clip_index } = req.body as { job_id: string; clip_index: number };
      const jobId = assertSafeId(String(job_id || ""), "job_id");
      const clipIndex = Number(clip_index);

      await updateJob(jobId, (j) => {
        const target = j.clips.find((c) => c.index === clipIndex);
        if (!target) return;
        target.subtitles.enabled = false;
      });

      const updatedClip = await rerenderClipFinalLayer(jobId, clipIndex);
      res.json({ clip: updatedClip });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "Error quitando subtítulos" });
    }
  });

  // Automatic Subtitle Translation via Gemini
  app.post("/api/subtitle/translate", async (req, res) => {
    try {
      const { job_id, clip_index, target_language, burn = true } = req.body as {
        job_id: string;
        clip_index: number;
        target_language: string;
        burn?: boolean;
      };
      const jobId = assertSafeId(String(job_id || ""), "job_id");
      const clipIndex = Number(clip_index);
      const found = getClip(jobId, clipIndex);
      if (!found) {
        res.status(404).json({ error: "Clip no encontrado" });
        return;
      }

      const sourceCaptions =
        found.clip.subtitles.originalCaptions.length > 0
          ? found.clip.subtitles.originalCaptions
          : found.clip.subtitles.captions;

      if (!sourceCaptions.length) {
        res.status(400).json({ error: "Este clip no tiene subtítulos detectados para traducir." });
        return;
      }

      const nextCaptions =
        target_language === "orig" || target_language === "none"
          ? sourceCaptions
          : await translateCaptions(sourceCaptions, target_language);

      await updateJob(jobId, (j) => {
        const target = j.clips.find((c) => c.index === clipIndex);
        if (!target) return;
        if (!target.subtitles.originalCaptions.length) {
          target.subtitles.originalCaptions = sourceCaptions;
        }
        target.subtitles.captions = nextCaptions;
        target.subtitles.language = target_language;
        target.subtitles.enabled = true;
      });

      const updatedClip = burn ? await rerenderClipFinalLayer(jobId, clipIndex) : getClip(jobId, clipIndex)?.clip;
      res.json({ clip: updatedClip, captions: nextCaptions });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "Error traduciendo subtítulos" });
    }
  });

  // OpenShorts HookModal apply & remove
  app.post("/api/hook", async (req, res) => {
    try {
      const { job_id, clip_index, hook } = req.body as {
        job_id: string;
        clip_index: number;
        hook: unknown;
      };
      const jobId = assertSafeId(String(job_id || ""), "job_id");
      const clipIndex = Number(clip_index);
      const parsedHook = hookConfigSchema.parse(hook);

      await updateJob(jobId, (j) => {
        const target = j.clips.find((c) => c.index === clipIndex);
        if (!target) return;
        target.hook = parsedHook;
      });

      const updatedClip = await rerenderClipFinalLayer(jobId, clipIndex);
      res.json({ clip: updatedClip });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Error aplicando Hook" });
    }
  });

  app.post("/api/hook/remove", async (req, res) => {
    try {
      const { job_id, clip_index } = req.body as { job_id: string; clip_index: number };
      const jobId = assertSafeId(String(job_id || ""), "job_id");
      const clipIndex = Number(clip_index);

      await updateJob(jobId, (j) => {
        const target = j.clips.find((c) => c.index === clipIndex);
        if (!target) return;
        target.hook = null;
      });

      const updatedClip = await rerenderClipFinalLayer(jobId, clipIndex);
      res.json({ clip: updatedClip });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "Error quitando Hook" });
    }
  });

  // OpenShorts VideoEffects apply
  app.post("/api/effects", async (req, res) => {
    try {
      const { job_id, clip_index, effects } = req.body as {
        job_id: string;
        clip_index: number;
        effects: unknown;
      };
      const jobId = assertSafeId(String(job_id || ""), "job_id");
      const clipIndex = Number(clip_index);
      const parsedEffects = effects ? effectsConfigSchema.parse(effects) : null;

      await updateJob(jobId, (j) => {
        const target = j.clips.find((c) => c.index === clipIndex);
        if (!target) return;
        target.effects = parsedEffects;
      });

      const updatedClip = await rerenderClipFinalLayer(jobId, clipIndex);
      res.json({ clip: updatedClip });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Error aplicando efectos" });
    }
  });

  // Full export & download
  app.post("/api/clip/export", async (req, res) => {
    try {
      const { job_id, clip_index } = req.body as { job_id: string; clip_index: number };
      const jobId = assertSafeId(String(job_id || ""), "job_id");
      const clipIndex = Number(clip_index);
      const updatedClip = await rerenderClipFinalLayer(jobId, clipIndex);
      res.json({
        clip: updatedClip,
        downloadUrl: `/api/clip/${jobId}/${clipIndex}/download`,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "Error exportando clip" });
    }
  });

  app.get("/api/clip/:jobId/:clipIndex/download", async (req, res) => {
    try {
      const jobId = assertSafeId(req.params.jobId, "jobId");
      const clipIndex = Number.parseInt(req.params.clipIndex, 10);
      const found = getClip(jobId, clipIndex);
      if (!found) {
        res.status(404).json({ error: "Clip no encontrado" });
        return;
      }
      const filePath = resolveConfinedPath(JOBS_DIR, jobId, assertSafeFilename(found.clip.currentFile));
      const safeTitle = found.clip.title.replace(/[^a-zA-Z0-9_-]+/g, "_").slice(0, 48) || `clip_${clipIndex + 1}`;
      res.download(filePath, `${safeTitle}.mp4`);
    } catch {
      res.status(404).json({ error: "Archivo no disponible" });
    }
  });

  // =========================================================================
  // Robust External REST API (/api/v1/*) for cloud & third-party integrations
  // =========================================================================
  app.get("/api/v1/openapi.json", (req, res) => {
    const baseUrl = `${req.protocol}://${req.get("host") || `localhost:${PORT}`}`;
    res.json(buildOpenApiSpec(baseUrl));
  });

  app.use("/api/v1", externalApiAuth);

  app.get("/api/v1/jobs", (_req, res) => {
    res.json({ jobs: listJobs() });
  });

  app.get("/api/v1/jobs/:jobId", (req, res) => {
    try {
      const job = getJob(assertSafeId(req.params.jobId, "jobId"));
      if (!job) {
        res.status(404).json({ error: "Job not found" });
        return;
      }
      res.json({ job });
    } catch {
      res.status(400).json({ error: "Invalid jobId" });
    }
  });

  app.post("/api/v1/jobs", async (req, res) => {
    try {
      const {
        url,
        projectName,
        durationPreset = "30-60",
        clipCount = 3,
        aspectRatio = "9:16",
        framingMode = "auto",
        subtitlePreset = "default",
        sourceLanguage = "es",
        translateTo = "none",
        autoHook = true,
        webhookUrl,
      } = req.body as Record<string, unknown>;

      if (typeof url !== "string" || !url.trim()) {
        res.status(400).json({ error: "url is required" });
        return;
      }

      const parsed = await validatePublicHttpUrl(url);
      const jobId = uuidv4();
      const job = await enqueueClipGenerationJob({
        jobId,
        name: typeof projectName === "string" && projectName.trim() ? projectName.trim().slice(0, 80) : parsed.hostname,
        sourceType: "url",
        sourceName: parsed.toString(),
        sourceUrl: parsed.toString(),
        config: {
          durationPreset: ["15-30", "30-60", "60-90", "auto"].includes(String(durationPreset))
            ? (durationPreset as JobConfig["durationPreset"])
            : "30-60",
          clipCount: Math.max(1, Math.min(12, Number(clipCount) || 3)),
          aspectRatio: String(aspectRatio) in ASPECT_DIMENSIONS ? (aspectRatio as AspectRatio) : "9:16",
          framingMode: ["auto", "track", "full", "split"].includes(String(framingMode))
            ? (framingMode as FramingMode)
            : "auto",
          subtitlePreset: String(subtitlePreset || "default"),
          sourceLanguage: String(sourceLanguage || "es"),
          translateTo: String(translateTo || "none"),
          autoHook: Boolean(autoHook),
        },
        webhookUrl: typeof webhookUrl === "string" ? webhookUrl : undefined,
      });
      res.status(202).json({ job });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Invalid request" });
    }
  });

  app.delete("/api/v1/jobs/:jobId", async (req, res) => {
    try {
      const ok = await deleteJob(assertSafeId(req.params.jobId, "jobId"));
      if (!ok) {
        res.status(404).json({ error: "Job not found" });
        return;
      }
      res.json({ deleted: true });
    } catch {
      res.status(400).json({ error: "Invalid jobId" });
    }
  });

  app.post("/api/v1/clips/:jobId/:clipIndex/translate", async (req, res) => {
    try {
      const jobId = assertSafeId(req.params.jobId, "jobId");
      const clipIndex = Number.parseInt(req.params.clipIndex, 10);
      const targetLanguage = String(req.body?.targetLanguage || "en");
      const found = getClip(jobId, clipIndex);
      if (!found) {
        res.status(404).json({ error: "Clip not found" });
        return;
      }
      const sourceCaptions = found.clip.subtitles.originalCaptions.length
        ? found.clip.subtitles.originalCaptions
        : found.clip.subtitles.captions;
      const translated = await translateCaptions(sourceCaptions, targetLanguage);
      await updateJob(jobId, (j) => {
        const t = j.clips.find((c) => c.index === clipIndex);
        if (!t) return;
        t.subtitles.captions = translated;
        t.subtitles.language = targetLanguage;
        t.subtitles.enabled = true;
      });
      const updated = await rerenderClipFinalLayer(jobId, clipIndex);
      res.json({ clip: updated });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "Translation failed" });
    }
  });

  app.post("/api/v1/clips/:jobId/:clipIndex/export", async (req, res) => {
    try {
      const jobId = assertSafeId(req.params.jobId, "jobId");
      const clipIndex = Number.parseInt(req.params.clipIndex, 10);
      const updated = await rerenderClipFinalLayer(jobId, clipIndex);
      res.json({
        clip: updated,
        downloadUrl: `/api/clip/${jobId}/${clipIndex}/download`,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "Export failed" });
    }
  });

  // Frontend middleware / static serving
  if (!isProduction) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
      },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), "dist");
    app.use(express.static(distDir));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distDir, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`ClipStream Studio server listening on http://0.0.0.0:${PORT}`);
  });
}

bootstrap().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
