import React, { useState } from "react";
import { Download, Loader2, Sparkles } from "lucide-react";
import { downloadBlobUrl, renderInBrowser } from "../../lib/renderInBrowser";
import type { EffectsConfig, HookConfig, SubtitleConfig } from "../../remotion/lib/types";
import type { ClipItem } from "../../types/studio";

interface EffectsExportPanelProps {
  jobId: string;
  clip: ClipItem;
  draftEffects: EffectsConfig;
  subtitleConfig: SubtitleConfig | null;
  hookConfig: HookConfig | null;
  onEffectsChange: (effects: EffectsConfig) => void;
  onClipUpdated: (clip: ClipItem) => void;
}

export default function EffectsExportPanel({
  jobId,
  clip,
  draftEffects,
  subtitleConfig,
  hookConfig,
  onEffectsChange,
  onClipUpdated,
}: EffectsExportPanelProps) {
  const [savingEffects, setSavingEffects] = useState(false);
  const [exportingServer, setExportingServer] = useState(false);
  const [exportingBrowser, setExportingBrowser] = useState(false);
  const [browserProgress, setBrowserProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const seg = draftEffects.segments[0] || {
    startSec: 0,
    endSec: Math.max(1, clip.duration),
    zoom: 1,
    zoomCenterX: 0.5,
    zoomCenterY: 0.5,
    brightness: 1,
    contrast: 1,
    saturate: 1,
  };

  const patchSeg = (patch: Partial<typeof seg>) => {
    onEffectsChange({
      segments: [{ ...seg, ...patch, endSec: Math.max(1, clip.duration) }],
    });
  };

  const handleSaveEffects = async () => {
    setSavingEffects(true);
    setError(null);
    try {
      const res = await fetch("/api/effects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          job_id: jobId,
          clip_index: clip.index,
          effects: draftEffects,
        }),
      });
      const data = (await res.json()) as { clip?: ClipItem; error?: string };
      if (!res.ok || !data.clip) throw new Error(data.error || "Error aplicando efectos");
      onClipUpdated(data.clip);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error aplicando efectos");
    } finally {
      setSavingEffects(false);
    }
  };

  const handleServerExport = async () => {
    setExportingServer(true);
    setError(null);
    try {
      const res = await fetch("/api/clip/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ job_id: jobId, clip_index: clip.index }),
      });
      const data = (await res.json()) as { clip?: ClipItem; downloadUrl?: string; error?: string };
      if (!res.ok || !data.downloadUrl) throw new Error(data.error || "Error exportando");
      if (data.clip) onClipUpdated(data.clip);
      const link = document.createElement("a");
      link.href = data.downloadUrl;
      link.download = `${clip.title.replace(/[^a-zA-Z0-9_-]+/g, "_")}.mp4`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error exportando MP4");
    } finally {
      setExportingServer(false);
    }
  };

  const handleBrowserExport = async () => {
    setExportingBrowser(true);
    setBrowserProgress(0);
    setError(null);
    try {
      const blobUrl = await renderInBrowser({
        videoUrl: clip.rawVideoUrl,
        durationInSeconds: clip.duration,
        aspectRatio: clip.aspectRatio,
        subtitles: subtitleConfig,
        hook: hookConfig,
        effects: draftEffects,
        onProgress: (p) => setBrowserProgress(Math.round(p * 100)),
      });
      downloadBlobUrl(blobUrl, `${clip.title.replace(/[^a-zA-Z0-9_-]+/g, "_")}.mp4`);
    } catch (err) {
      setError(
        err instanceof Error
          ? `Render WebCodecs no disponible en este navegador (${err.message}). Usa Exportar MP4 en servidor.`
          : "Error en renderizado WebCodecs"
      );
    } finally {
      setExportingBrowser(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="space-y-3">
        <p className="text-xs font-medium text-zinc-400">Zoom y color (VideoEffects)</p>

        <div>
          <div className="flex justify-between text-xs text-zinc-300 mb-1 font-mono-tabular">
            <span>Zoom</span>
            <span>{seg.zoom.toFixed(2)}x</span>
          </div>
          <input
            type="range"
            min={1}
            max={2}
            step={0.05}
            value={seg.zoom}
            onChange={(e) => patchSeg({ zoom: Number(e.target.value) })}
            className="w-full accent-[#E5A93C]"
          />
        </div>

        <div>
          <div className="flex justify-between text-xs text-zinc-300 mb-1 font-mono-tabular">
            <span>Brillo</span>
            <span>{Math.round(seg.brightness * 100)}%</span>
          </div>
          <input
            type="range"
            min={0.7}
            max={1.3}
            step={0.05}
            value={seg.brightness}
            onChange={(e) => patchSeg({ brightness: Number(e.target.value) })}
            className="w-full accent-[#E5A93C]"
          />
        </div>

        <div>
          <div className="flex justify-between text-xs text-zinc-300 mb-1 font-mono-tabular">
            <span>Contraste</span>
            <span>{Math.round(seg.contrast * 100)}%</span>
          </div>
          <input
            type="range"
            min={0.7}
            max={1.4}
            step={0.05}
            value={seg.contrast}
            onChange={(e) => patchSeg({ contrast: Number(e.target.value) })}
            className="w-full accent-[#E5A93C]"
          />
        </div>

        <div>
          <div className="flex justify-between text-xs text-zinc-300 mb-1 font-mono-tabular">
            <span>Saturación</span>
            <span>{Math.round(seg.saturate * 100)}%</span>
          </div>
          <input
            type="range"
            min={0.5}
            max={1.6}
            step={0.05}
            value={seg.saturate}
            onChange={(e) => patchSeg({ saturate: Number(e.target.value) })}
            className="w-full accent-[#E5A93C]"
          />
        </div>

        <button
          type="button"
          onClick={handleSaveEffects}
          disabled={savingEffects}
          className="w-full py-2 px-3 rounded-lg border border-zinc-700 hover:border-[#E5A93C] text-xs font-medium text-zinc-200 flex items-center justify-center gap-2 transition-colors"
        >
          {savingEffects && <Loader2 size={13} className="animate-spin" />}
          Guardar efectos en video
        </button>
      </div>

      {error && <p className="text-xs text-red-400">{error}</p>}

      {/* Export Actions */}
      <div className="pt-4 border-t border-zinc-800/80 space-y-2.5">
        <p className="text-xs font-medium text-zinc-400">Exportar resultado final</p>

        <button
          type="button"
          onClick={handleServerExport}
          disabled={exportingServer || exportingBrowser}
          className="w-full py-2.5 px-4 rounded-lg bg-[#E5A93C] hover:bg-[#EEB955] disabled:opacity-50 text-[#09090B] text-xs font-semibold flex items-center justify-center gap-2 transition-colors"
        >
          {exportingServer ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
          {exportingServer ? "Renderizando MP4..." : "Exportar y descargar MP4 (FFmpeg)"}
        </button>

        <button
          type="button"
          onClick={handleBrowserExport}
          disabled={exportingServer || exportingBrowser}
          className="w-full py-2 px-3 rounded-lg border border-zinc-700 hover:border-zinc-500 disabled:opacity-50 text-xs text-zinc-200 flex items-center justify-center gap-2 transition-colors"
        >
          {exportingBrowser ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}
          {exportingBrowser
            ? `Renderizando en navegador (${browserProgress}%)...`
            : "Renderizar en navegador (WebCodecs)"}
        </button>
      </div>
    </div>
  );
}
