import React, { useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowRight,
  Check,
  Film,
  Link2,
  Loader2,
  Upload,
  X,
} from "lucide-react";
import type { AspectRatio } from "../remotion/lib/types";
import {
  SUBTITLE_PRESETS,
  SUPPORTED_TRANSLATE_LANGUAGES,
  type FramingMode,
  type JobConfig,
  type JobStage,
  type ProjectJob,
} from "../types/studio";

interface CreateClipsViewProps {
  activeJob: ProjectJob | null;
  onJobStarted: (job: ProjectJob) => void;
  onJobUpdated: (job: ProjectJob) => void;
  onGoToMyClips: (jobId?: string) => void;
  onOpenClipInEditor: (jobId: string, clipIndex: number) => void;
}

const STAGE_STEPS: Array<{ key: JobStage; label: string }> = [
  { key: "downloading", label: "Preparación de video" },
  { key: "probing", label: "Análisis técnico de pistas" },
  { key: "transcribing", label: "Transcripción con marcas de tiempo" },
  { key: "analyzing_moments", label: "Detección de momentos destacados" },
  { key: "tracking_faces", label: "Seguimiento facial y escenas" },
  { key: "cutting_clips", label: "Corte y reencuadre FFmpeg" },
  { key: "subtitling", label: "Subtítulos y traducción" },
];

export default function CreateClipsView({
  activeJob,
  onJobStarted,
  onJobUpdated,
  onGoToMyClips,
  onOpenClipInEditor,
}: CreateClipsViewProps) {
  const [sourceMode, setSourceMode] = useState<"upload" | "url">("upload");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploadId, setUploadId] = useState<string | null>(null);
  const [uploadProgress, setUploadProgress] = useState<number>(0);
  const [uploading, setUploading] = useState(false);

  const [videoUrl, setVideoUrl] = useState("");
  const [projectName, setProjectName] = useState("");

  const [durationPreset, setDurationPreset] = useState<JobConfig["durationPreset"]>("30-60");
  const [clipCount, setClipCount] = useState(3);
  const [aspectRatio, setAspectRatio] = useState<AspectRatio>("9:16");
  const [framingMode, setFramingMode] = useState<FramingMode>("auto");
  const [subtitlePreset, setSubtitlePreset] = useState("default");
  const [translateTo, setTranslateTo] = useState("none");
  const [autoHook, setAutoHook] = useState(true);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Subscribe to SSE progress when activeJob is running
  useEffect(() => {
    if (!activeJob) return;
    if (activeJob.status === "completed" || activeJob.status === "failed") return;

    const es = new EventSource(`/api/jobs/${activeJob.id}/events`);
    es.onmessage = (ev) => {
      try {
        const data = JSON.parse(ev.data) as { job?: ProjectJob };
        if (data.job) onJobUpdated(data.job);
      } catch {
        // Ignore malformed SSE chunk
      }
    };

    const poll = setInterval(async () => {
      try {
        const res = await fetch(`/api/jobs/${activeJob.id}`);
        if (res.ok) {
          const data = (await res.json()) as { job: ProjectJob };
          onJobUpdated(data.job);
        }
      } catch {
        // Keep polling gracefully
      }
    }, 2500);

    return () => {
      es.close();
      clearInterval(poll);
    };
  }, [activeJob?.id, activeJob?.status, onJobUpdated]);

  const handleFileUpload = (file: File) => {
    setError(null);
    setSelectedFile(file);
    setUploadId(null);
    setUploading(true);
    setUploadProgress(0);
    if (!projectName.trim()) {
      setProjectName(file.name.replace(/\.[^.]+$/, ""));
    }

    const formData = new FormData();
    formData.append("file", file);

    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/uploads");
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) {
        setUploadProgress(Math.round((e.loaded / e.total) * 100));
      }
    };
    xhr.onload = () => {
      setUploading(false);
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          const data = JSON.parse(xhr.responseText) as { uploadId: string };
          setUploadId(data.uploadId);
          setUploadProgress(100);
        } catch {
          setError("Error interpretando respuesta de subida.");
        }
      } else {
        try {
          const err = JSON.parse(xhr.responseText) as { error?: string };
          setError(err.error || "No se pudo subir el video.");
        } catch {
          setError("No se pudo subir el video.");
        }
      }
    };
    xhr.onerror = () => {
      setUploading(false);
      setError("Error de red al subir el video.");
    };
    xhr.send(formData);
  };

  const handleStartAnalysis = async () => {
    setError(null);
    if (sourceMode === "upload" && !uploadId) {
      setError("Sube un video primero antes de iniciar el análisis.");
      return;
    }
    if (sourceMode === "url" && !videoUrl.trim()) {
      setError("Introduce un enlace de video válido (.mp4, .webm, .mov o .m3u8).");
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch("/api/process", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          uploadId: sourceMode === "upload" ? uploadId : undefined,
          url: sourceMode === "url" ? videoUrl.trim() : undefined,
          projectName: projectName.trim() || undefined,
          durationPreset,
          clipCount,
          aspectRatio,
          framingMode,
          subtitlePreset,
          translateTo,
          autoHook,
        }),
      });
      const data = (await res.json()) as { job?: ProjectJob; error?: string };
      if (!res.ok || !data.job) {
        throw new Error(data.error || "No se pudo iniciar el procesamiento.");
      }
      onJobStarted(data.job);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error al iniciar análisis");
    } finally {
      setSubmitting(false);
    }
  };

  const resetSource = () => {
    setSelectedFile(null);
    setUploadId(null);
    setUploadProgress(0);
    setVideoUrl("");
    setError(null);
  };

  const activeStageIdx = activeJob
    ? STAGE_STEPS.findIndex((s) => s.key === activeJob.stage)
    : -1;

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-8">
      <div className="mb-8">
        <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-zinc-100 text-balance">
          Crear clips desde un stream o video
        </h1>
        <p className="mt-2 text-sm text-zinc-400 max-w-2xl">
          Sube una grabación o pega un enlace compatible. La IA detectará los mejores momentos, seguirá el rostro del streamer, ajustará el encuadre y generará subtítulos listos para editar.
        </p>
      </div>

      {/* Active Job Progress Panel */}
      {activeJob && (
        <div className="mb-8 rounded-xl border border-zinc-800 bg-[#111114] p-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-zinc-800/80">
            <div>
              <div className="flex items-center gap-2.5 text-xs text-zinc-400">
                <span>{activeJob.name}</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono-tabular">{activeJob.config.aspectRatio}</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono-tabular">{activeJob.config.clipCount} clips</span>
              </div>
              <h2 className="mt-1 text-lg font-medium text-zinc-100">{activeJob.message}</h2>
            </div>

            <div className="flex items-center gap-3 shrink-0">
              <span className="font-mono-tabular text-xl font-semibold text-[#E5A93C]">
                {activeJob.progress}%
              </span>
              {activeJob.status === "completed" && (
                <button
                  onClick={() => onGoToMyClips(activeJob.id)}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#E5A93C] hover:bg-[#EEB955] text-[#09090B] text-sm font-semibold transition-colors whitespace-nowrap"
                >
                  Ver clips generados
                  <ArrowRight size={15} />
                </button>
              )}
            </div>
          </div>

          {/* Progress Bar */}
          <div className="mt-5 h-1.5 w-full rounded-full bg-zinc-800 overflow-hidden">
            <div
              className={`h-full transition-all duration-500 ${
                activeJob.status === "failed" ? "bg-red-500" : "bg-[#E5A93C]"
              }`}
              style={{ width: `${activeJob.progress}%` }}
            />
          </div>

          {/* Stage Checklist */}
          <div className="mt-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {STAGE_STEPS.map((step, idx) => {
              const isDone =
                activeJob.status === "completed" ||
                (activeStageIdx > idx && activeJob.status !== "failed");
              const isCurrent = activeJob.stage === step.key && activeJob.status === "processing";
              return (
                <div
                  key={step.key}
                  className={`flex items-center gap-2.5 px-3 py-2 rounded-lg border text-xs ${
                    isCurrent
                      ? "border-[#E5A93C]/60 bg-[#E5A93C]/5 text-zinc-100"
                      : isDone
                      ? "border-zinc-800 bg-zinc-900/50 text-zinc-300"
                      : "border-zinc-800/50 text-zinc-500"
                  }`}
                >
                  {isCurrent ? (
                    <Loader2 size={14} className="animate-spin text-[#E5A93C] shrink-0" />
                  ) : isDone ? (
                    <Check size={14} className="text-emerald-400 shrink-0" />
                  ) : (
                    <span className="w-3.5 h-3.5 rounded-full border border-zinc-700 shrink-0" />
                  )}
                  <span className="truncate">{step.label}</span>
                </div>
              );
            })}
          </div>

          {activeJob.status === "failed" && activeJob.error && (
            <div className="mt-4 flex items-center gap-2 rounded-lg border border-red-900/60 bg-red-950/30 px-4 py-3 text-sm text-red-300">
              <AlertCircle size={16} className="shrink-0" />
              <span>{activeJob.error}</span>
            </div>
          )}

          {activeJob.status === "completed" && activeJob.clips.length > 0 && (
            <div className="mt-6 pt-5 border-t border-zinc-800/80">
              <div className="flex items-center justify-between mb-3">
                <span className="text-xs font-medium text-zinc-400">
                  Clips listos para editar
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {activeJob.clips.map((clip) => (
                  <div
                    key={clip.id}
                    className="flex items-center justify-between gap-3 p-3 rounded-lg border border-zinc-800 bg-[#18181B]"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-zinc-100 truncate">{clip.title}</p>
                      <p className="text-xs text-zinc-400 font-mono-tabular mt-0.5">
                        {clip.duration.toFixed(1)}s · {clip.aspectRatio}
                      </p>
                    </div>
                    <button
                      onClick={() => onOpenClipInEditor(activeJob.id, clip.index)}
                      className="px-3 py-1.5 rounded-md border border-zinc-700 hover:border-[#E5A93C] text-xs font-medium text-zinc-200 hover:text-[#E5A93C] transition-colors shrink-0"
                    >
                      Editar
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Main 2-Column Creator Studio */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Source Input */}
        <div className="lg:col-span-7 rounded-xl border border-zinc-800 bg-[#111114] p-6">
          <div className="flex items-center justify-between gap-4 mb-5">
            <h2 className="text-base font-medium text-zinc-100">1. Origen del video</h2>
            <div className="flex items-center gap-1 p-1 rounded-lg bg-[#09090B] border border-zinc-800">
              <button
                type="button"
                onClick={() => setSourceMode("upload")}
                className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                  sourceMode === "upload"
                    ? "bg-zinc-800 text-zinc-100"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                Subir archivo
              </button>
              <button
                type="button"
                onClick={() => setSourceMode("url")}
                className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                  sourceMode === "url"
                    ? "bg-zinc-800 text-zinc-100"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                Enlace directo
              </button>
            </div>
          </div>

          {sourceMode === "upload" ? (
            <div>
              <input
                ref={fileInputRef}
                type="file"
                accept="video/mp4,video/webm,video/quicktime,video/x-matroska,.mp4,.mov,.webm,.mkv"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) handleFileUpload(file);
                }}
              />

              {!selectedFile ? (
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragActive(true);
                  }}
                  onDragLeave={() => setDragActive(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragActive(false);
                    const file = e.dataTransfer.files?.[0];
                    if (file) handleFileUpload(file);
                  }}
                  onClick={() => fileInputRef.current?.click()}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") fileInputRef.current?.click();
                  }}
                  className={`cursor-pointer rounded-xl border border-dashed p-10 text-center transition-colors ${
                    dragActive
                      ? "border-[#E5A93C] bg-[#E5A93C]/5"
                      : "border-zinc-700 hover:border-zinc-500 bg-[#09090B]/60"
                  }`}
                >
                  <div className="mx-auto w-11 h-11 rounded-lg bg-zinc-900 border border-zinc-800 flex items-center justify-center mb-4">
                    <Upload size={20} className="text-[#E5A93C]" />
                  </div>
                  <p className="text-sm font-medium text-zinc-100">
                    Arrastra tu video aquí o haz clic para seleccionarlo
                  </p>
                  <p className="mt-1.5 text-xs text-zinc-500">
                    MP4, MOV, WebM o MKV · Hasta 1.5 GB
                  </p>
                </div>
              ) : (
                <div className="rounded-xl border border-zinc-800 bg-[#09090B] p-5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-10 h-10 rounded-lg bg-zinc-900 border border-zinc-800 flex items-center justify-center shrink-0">
                        <Film size={18} className="text-[#E5A93C]" />
                      </div>
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-zinc-100 truncate">
                          {selectedFile.name}
                        </p>
                        <p className="text-xs text-zinc-400 font-mono-tabular mt-0.5">
                          {(selectedFile.size / (1024 * 1024)).toFixed(1)} MB
                          {uploading ? ` · Subiendo ${uploadProgress}%` : uploadId ? " · Listo para analizar" : ""}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={resetSource}
                      className="p-1.5 rounded-md text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800"
                      title="Cambiar archivo"
                    >
                      <X size={16} />
                    </button>
                  </div>

                  {uploading && (
                    <div className="mt-4 h-1.5 w-full rounded-full bg-zinc-800 overflow-hidden">
                      <div
                        className="h-full bg-[#E5A93C] transition-all duration-200"
                        style={{ width: `${uploadProgress}%` }}
                      />
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              <label className="block text-xs font-medium text-zinc-400">
                URL directa del video o stream (.mp4, .webm, .mov, .m3u8)
              </label>
              <div className="relative">
                <Link2 size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-zinc-500" />
                <input
                  type="url"
                  value={videoUrl}
                  onChange={(e) => setVideoUrl(e.target.value)}
                  placeholder="https://cdn.ejemplo.com/streams/partida.mp4"
                  className="w-full rounded-lg border border-zinc-800 bg-[#09090B] pl-10 pr-4 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-[#E5A93C]"
                />
              </div>
              <p className="text-xs text-zinc-500 leading-relaxed">
                Soporta archivos multimedia directos y manifiestos HLS (.m3u8) accesibles públicamente. Para grabaciones locales de OBS o Twitch VOD descargados, usa la pestaña Subir archivo.
              </p>
            </div>
          )}

          {/* Project Name */}
          <div className="mt-5 pt-5 border-t border-zinc-800/80">
            <label className="block text-xs font-medium text-zinc-400 mb-2">
              Nombre del proyecto
            </label>
            <input
              type="text"
              value={projectName}
              onChange={(e) => setProjectName(e.target.value)}
              placeholder="Ej. Stream Valorant Rankeds · 27 Nov"
              className="w-full rounded-lg border border-zinc-800 bg-[#09090B] px-3.5 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-[#E5A93C]"
            />
          </div>
        </div>

        {/* Right: Clip & AI Settings */}
        <div className="lg:col-span-5 rounded-xl border border-zinc-800 bg-[#111114] p-6 space-y-5">
          <h2 className="text-base font-medium text-zinc-100">2. Configuración de clips</h2>

          {/* Duration & Count */}
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-zinc-400 mb-2">
                Duración de clips
              </label>
              <select
                value={durationPreset}
                onChange={(e) => setDurationPreset(e.target.value as JobConfig["durationPreset"])}
                className="w-full rounded-lg border border-zinc-800 bg-[#09090B] px-3 py-2 text-sm text-zinc-100 focus:outline-none focus:border-[#E5A93C]"
              >
                <option value="15-30">15 – 30 seg</option>
                <option value="30-60">30 – 60 seg</option>
                <option value="60-90">60 – 90 seg</option>
                <option value="auto">Automática (IA)</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-zinc-400 mb-2">
                Cantidad de clips
              </label>
              <select
                value={clipCount}
                onChange={(e) => setClipCount(Number(e.target.value))}
                className="w-full rounded-lg border border-zinc-800 bg-[#09090B] px-3 py-2 text-sm text-zinc-100 font-mono-tabular focus:outline-none focus:border-[#E5A93C]"
              >
                {[1, 2, 3, 4, 5, 6, 8, 10, 12].map((n) => (
                  <option key={n} value={n}>
                    {n} {n === 1 ? "clip" : "clips"}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Aspect Ratio */}
          <div>
            <label className="block text-xs font-medium text-zinc-400 mb-2">
              Formato de salida
            </label>
            <div className="grid grid-cols-4 gap-2">
              {(["9:16", "4:5", "1:1", "16:9"] as AspectRatio[]).map((ratio) => (
                <button
                  key={ratio}
                  type="button"
                  onClick={() => setAspectRatio(ratio)}
                  className={`py-2 px-2 rounded-lg border text-xs font-mono-tabular font-medium transition-colors ${
                    aspectRatio === ratio
                      ? "border-[#E5A93C] bg-[#E5A93C]/10 text-[#E5A93C]"
                      : "border-zinc-800 bg-[#09090B] text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  {ratio}
                </button>
              ))}
            </div>
          </div>

          {/* Framing / Face Tracking */}
          <div>
            <label className="block text-xs font-medium text-zinc-400 mb-2">
              Seguimiento facial y encuadre
            </label>
            <select
              value={framingMode}
              onChange={(e) => setFramingMode(e.target.value as FramingMode)}
              className="w-full rounded-lg border border-zinc-800 bg-[#09090B] px-3 py-2 text-sm text-zinc-100 focus:outline-none focus:border-[#E5A93C]"
            >
              <option value="auto">Automático (Rostro o Split Webcam+Juego)</option>
              <option value="track">Seguimiento del rostro del streamer</option>
              <option value="split">Split vertical (Webcam arriba + Gameplay abajo)</option>
              <option value="full">Encuadre completo con fondo difuminado</option>
            </select>
          </div>

          {/* Subtitles + Automatic Translation */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-zinc-400 mb-2">
                Estilo de subtítulos
              </label>
              <select
                value={subtitlePreset}
                onChange={(e) => setSubtitlePreset(e.target.value)}
                className="w-full rounded-lg border border-zinc-800 bg-[#09090B] px-3 py-2 text-sm text-zinc-100 focus:outline-none focus:border-[#E5A93C]"
              >
                {SUBTITLE_PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-zinc-400 mb-2">
                Traducir subtítulos
              </label>
              <select
                value={translateTo}
                onChange={(e) => setTranslateTo(e.target.value)}
                className="w-full rounded-lg border border-zinc-800 bg-[#09090B] px-3 py-2 text-sm text-zinc-100 focus:outline-none focus:border-[#E5A93C]"
              >
                {SUPPORTED_TRANSLATE_LANGUAGES.map((lang) => (
                  <option key={lang.code} value={lang.code}>
                    {lang.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Auto Hook toggle */}
          <label className="flex items-center justify-between pt-1 cursor-pointer">
            <span className="text-xs text-zinc-300">
              Generar título gancho (Hook) automático en pantalla
            </span>
            <input
              type="checkbox"
              checked={autoHook}
              onChange={(e) => setAutoHook(e.target.checked)}
              className="w-4 h-4 accent-[#E5A93C] rounded"
            />
          </label>

          {error && (
            <div className="flex items-center gap-2 rounded-lg border border-red-900/60 bg-red-950/30 px-3.5 py-2.5 text-xs text-red-300">
              <AlertCircle size={15} className="shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <button
            type="button"
            onClick={handleStartAnalysis}
            disabled={submitting || uploading || (sourceMode === "upload" && !uploadId)}
            className="w-full py-3 px-4 rounded-lg bg-[#E5A93C] hover:bg-[#EEB955] disabled:opacity-45 disabled:cursor-not-allowed text-[#09090B] text-sm font-semibold transition-colors flex items-center justify-center gap-2"
          >
            {submitting ? (
              <>
                <Loader2 size={16} className="animate-spin" />
                Iniciando análisis...
              </>
            ) : (
              "Analizar con IA y generar clips"
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
