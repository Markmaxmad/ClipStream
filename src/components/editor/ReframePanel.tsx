import React, { useCallback, useEffect, useRef, useState } from "react";
import { Columns2, Loader2, Pause, Play, RotateCcw, Sparkles } from "lucide-react";
import type { AspectRatio } from "../../remotion/lib/types";
import type { ClipItem, FramingMode, SceneItem } from "../../types/studio";

interface ReframePanelProps {
  jobId: string;
  clip: ClipItem;
  onClipUpdated: (clip: ClipItem) => void;
}

function fmt(t: number): string {
  if (!Number.isFinite(t)) return "0:00";
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, "0")}`;
}

export default function ReframePanel({ jobId, clip, onClipUpdated }: ReframePanelProps) {
  const [scenes, setScenes] = useState<SceneItem[]>(clip.scenes);
  const [aspectRatio, setAspectRatio] = useState<AspectRatio>(clip.aspectRatio);
  const [framing, setFraming] = useState<FramingMode>(clip.framing);
  const [widthFraction, setWidthFraction] = useState(0.35);
  const [previewUrl, setPreviewUrl] = useState("");
  const [playingScene, setPlayingScene] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setScenes(clip.scenes);
    setAspectRatio(clip.aspectRatio);
    setFraming(clip.framing);
    setPlayingScene(null);
    let cancelled = false;
    fetch(`/api/clip/${jobId}/${clip.index}/scenes`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (cancelled || !data) return;
        setScenes(data.scenes || clip.scenes);
        setWidthFraction(data.widthFraction || 0.35);
        setPreviewUrl(data.previewUrl || "");
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [jobId, clip.index, clip.scenes, clip.aspectRatio, clip.framing]);

  const updateSceneCenter = (idx: number, x: number) => {
    const clamped = Math.max(widthFraction / 2, Math.min(1 - widthFraction / 2, x));
    setScenes((prev) =>
      prev.map((s) => (s.index === idx ? { ...s, centerX: Math.round(clamped * 1000) / 1000 } : s))
    );
  };

  const updateSceneSplit = (idx: number, which: "top" | "bottom", x: number) => {
    const clamped = Math.max(0.15, Math.min(0.85, x));
    setScenes((prev) =>
      prev.map((s) => {
        if (s.index !== idx) return s;
        const cur = s.split || { top: { x: 0.8 }, bottom: { x: 0.5 } };
        return {
          ...s,
          split: {
            ...cur,
            [which]: { x: Math.round(clamped * 1000) / 1000 },
          },
        };
      })
    );
  };

  const toggleSplit = (idx: number) => {
    setScenes((prev) =>
      prev.map((s) => {
        if (s.index !== idx) return s;
        return {
          ...s,
          split: s.split ? null : { top: { x: 0.8 }, bottom: { x: 0.5 } },
        };
      })
    );
  };

  const applyReframe = async (autoTrack = false) => {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/clip/reframe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          job_id: jobId,
          clip_index: clip.index,
          aspect_ratio: aspectRatio,
          framing,
          scenes,
          auto_track: autoTrack,
        }),
      });
      const data = (await res.json()) as { clip?: ClipItem; error?: string };
      if (!res.ok || !data.clip) {
        throw new Error(data.error || "No se pudo aplicar el reencuadre.");
      }
      onClipUpdated(data.clip);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error aplicando reencuadre");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Aspect Ratio */}
      <div>
        <p className="text-xs font-medium text-zinc-400 mb-2">Formato de salida</p>
        <div className="grid grid-cols-4 gap-1.5">
          {(["9:16", "4:5", "1:1", "16:9"] as AspectRatio[]).map((r) => (
            <button
              key={r}
              type="button"
              onClick={() => setAspectRatio(r)}
              className={`py-1.5 rounded-md border text-xs font-mono-tabular transition-colors ${
                aspectRatio === r
                  ? "border-[#E5A93C] bg-[#E5A93C]/10 text-[#E5A93C]"
                  : "border-zinc-800 bg-[#09090B] text-zinc-400 hover:text-zinc-200"
              }`}
            >
              {r}
            </button>
          ))}
        </div>
      </div>

      {/* Framing Mode */}
      <div>
        <p className="text-xs font-medium text-zinc-400 mb-2">Modo de encuadre</p>
        <div className="grid grid-cols-2 gap-1.5">
          {[
            { value: "auto", label: "Auto IA" },
            { value: "track", label: "Seguimiento rostro" },
            { value: "split", label: "Split Webcam + Juego" },
            { value: "full", label: "Encuadre completo" },
          ].map((opt) => (
            <button
              key={opt.value}
              type="button"
              onClick={() => setFraming(opt.value as FramingMode)}
              className={`py-2 px-2.5 rounded-md border text-xs transition-colors ${
                framing === opt.value
                  ? "border-[#E5A93C] bg-[#E5A93C]/10 text-[#E5A93C]"
                  : "border-zinc-800 bg-[#09090B] text-zinc-400 hover:text-zinc-200"
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      <button
        type="button"
        onClick={() => applyReframe(true)}
        disabled={saving}
        className="w-full py-2 px-3 rounded-lg border border-zinc-700 hover:border-[#E5A93C] text-xs font-medium text-zinc-200 flex items-center justify-center gap-2 transition-colors disabled:opacity-50"
      >
        <Sparkles size={13} className="text-[#E5A93C]" />
        Re-detectar rostro del streamer con IA
      </button>

      {/* Scene-by-Scene OpenShorts ReframeEditor Rows */}
      <div className="space-y-4 pt-2 border-t border-zinc-800/80">
        <div className="flex items-center justify-between">
          <p className="text-xs font-medium text-zinc-400">
            Escenas ({scenes.length})
          </p>
          <span className="text-[11px] text-zinc-500">Arrastra el recuadro</span>
        </div>

        {scenes.map((scene) => (
          <SceneCropRow
            key={scene.index}
            scene={scene}
            widthFraction={widthFraction}
            previewUrl={previewUrl}
            clipStart={clip.segments[0]?.start ?? 0}
            playing={playingScene === scene.index}
            onPlayToggle={() =>
              setPlayingScene((prev) => (prev === scene.index ? null : scene.index))
            }
            onMoveSingle={(x) => updateSceneCenter(scene.index, x)}
            onMoveHalf={(which, x) => updateSceneSplit(scene.index, which, x)}
            onToggleSplit={() => toggleSplit(scene.index)}
            onReset={() => updateSceneCenter(scene.index, 0.5)}
          />
        ))}
      </div>

      {error && <p className="text-xs text-red-400">{error}</p>}

      <button
        type="button"
        onClick={() => applyReframe(false)}
        disabled={saving}
        className="w-full py-2.5 px-4 rounded-lg bg-[#E5A93C] hover:bg-[#EEB955] disabled:opacity-50 text-[#09090B] text-xs font-semibold flex items-center justify-center gap-2 transition-colors"
      >
        {saving && <Loader2 size={14} className="animate-spin" />}
        {saving ? "Re-renderizando encuadre..." : "Aplicar reencuadre"}
      </button>
    </div>
  );
}

interface SceneCropRowProps {
  scene: SceneItem;
  widthFraction: number;
  previewUrl: string;
  clipStart: number;
  playing: boolean;
  onPlayToggle: () => void;
  onMoveSingle: (x: number) => void;
  onMoveHalf: (which: "top" | "bottom", x: number) => void;
  onToggleSplit: () => void;
  onReset: () => void;
}

function SceneCropRow({
  scene,
  widthFraction,
  previewUrl,
  clipStart,
  playing,
  onPlayToggle,
  onMoveSingle,
  onMoveHalf,
  onToggleSplit,
  onReset,
}: SceneCropRowProps) {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [dragging, setDragging] = useState<null | "single" | "top" | "bottom">(null);

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    if (!playing) {
      v.pause();
      return;
    }
    const absStart = clipStart + scene.start;
    const absEnd = clipStart + scene.end;
    v.currentTime = absStart;
    v.play().catch(() => {});
    const onTime = () => {
      if (v.currentTime >= absEnd) v.pause();
    };
    v.addEventListener("timeupdate", onTime);
    return () => v.removeEventListener("timeupdate", onTime);
  }, [playing, clipStart, scene.start, scene.end]);

  const fractionFromX = useCallback((clientX: number) => {
    const rect = boxRef.current?.getBoundingClientRect();
    if (!rect || !rect.width) return 0.5;
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  }, []);

  useEffect(() => {
    if (!dragging) return;
    const move = (e: MouseEvent | TouchEvent) => {
      const clientX = "touches" in e ? e.touches[0].clientX : e.clientX;
      const f = fractionFromX(clientX);
      if (dragging === "single") onMoveSingle(f);
      else onMoveHalf(dragging, f);
    };
    const up = () => setDragging(null);
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
    window.addEventListener("touchmove", move);
    window.addEventListener("touchend", up);
    return () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      window.removeEventListener("touchmove", move);
      window.removeEventListener("touchend", up);
    };
  }, [dragging, fractionFromX, onMoveSingle, onMoveHalf]);

  const isSplit = Boolean(scene.split);
  const wf = Math.min(0.95, Math.max(0.2, widthFraction));

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between text-xs">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onPlayToggle}
            className="text-zinc-300 hover:text-[#E5A93C] transition-colors"
            title="Reproducir escena"
          >
            {playing ? <Pause size={13} /> : <Play size={13} />}
          </button>
          <span className="font-mono-tabular text-zinc-400">
            Escena {scene.index + 1} · {fmt(scene.start)}–{fmt(scene.end)}
          </span>
        </div>

        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={onToggleSplit}
            className={`inline-flex items-center gap-1 transition-colors ${
              isSplit ? "text-[#E5A93C]" : "text-zinc-400 hover:text-zinc-200"
            }`}
          >
            <Columns2 size={12} />
            Split
          </button>
          <button
            type="button"
            onClick={onReset}
            className="text-zinc-500 hover:text-zinc-200"
            title="Centrar"
          >
            <RotateCcw size={12} />
          </button>
        </div>
      </div>

      <div
        ref={boxRef}
        className="relative overflow-hidden rounded-lg border border-zinc-800 bg-black select-none aspect-video"
      >
        {playing && previewUrl ? (
          <video ref={videoRef} src={previewUrl} playsInline className="w-full h-full object-cover" />
        ) : scene.thumbnailUrl ? (
          <img
            src={scene.thumbnailUrl}
            alt={`Escena ${scene.index + 1}`}
            draggable={false}
            className="w-full h-full object-cover pointer-events-none"
          />
        ) : null}

        {!isSplit && (
          <>
            <div
              className="absolute inset-y-0 left-0 bg-black/60 pointer-events-none"
              style={{ width: `${Math.max(0, (scene.centerX - wf / 2) * 100)}%` }}
            />
            <div
              className="absolute inset-y-0 right-0 bg-black/60 pointer-events-none"
              style={{ width: `${Math.max(0, (1 - (scene.centerX + wf / 2)) * 100)}%` }}
            />
            <div
              onMouseDown={(e) => {
                e.stopPropagation();
                setDragging("single");
              }}
              onTouchStart={(e) => {
                e.stopPropagation();
                setDragging("single");
              }}
              className="absolute inset-y-0 border-2 border-[#E5A93C] cursor-ew-resize"
              style={{
                left: `${Math.max(0, (scene.centerX - wf / 2) * 100)}%`,
                width: `${wf * 100}%`,
              }}
            />
          </>
        )}

        {isSplit && scene.split && (
          <>
            <div
              onMouseDown={(e) => {
                e.stopPropagation();
                setDragging("top");
              }}
              className="absolute inset-y-0 border-2 border-[#E5A93C] cursor-ew-resize"
              style={{
                left: `${Math.max(0, (scene.split.top.x - wf / 2) * 100)}%`,
                width: `${wf * 100}%`,
              }}
            >
              <span className="absolute top-1 left-1 px-1 py-0.5 rounded bg-[#E5A93C] text-[#09090B] text-[10px] font-semibold">
                Arriba
              </span>
            </div>
            <div
              onMouseDown={(e) => {
                e.stopPropagation();
                setDragging("bottom");
              }}
              className="absolute inset-y-0 border-2 border-sky-400 cursor-ew-resize"
              style={{
                left: `${Math.max(0, (scene.split.bottom.x - wf / 2) * 100)}%`,
                width: `${wf * 100}%`,
              }}
            >
              <span className="absolute bottom-1 left-1 px-1 py-0.5 rounded bg-sky-400 text-[#09090B] text-[10px] font-semibold">
                Abajo
              </span>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
