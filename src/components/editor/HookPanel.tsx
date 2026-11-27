import React, { useState } from "react";
import { Loader2, Trash2 } from "lucide-react";
import type { HookConfig, HookEntrance, HookFont, HookPosition, HookSize, HookStyle } from "../../remotion/lib/types";
import { HOOK_FONT_OPTIONS, HOOK_STYLE_OPTIONS, type ClipItem } from "../../types/studio";

interface HookPanelProps {
  jobId: string;
  clip: ClipItem;
  draftHook: HookConfig;
  onDraftChange: (hook: HookConfig) => void;
  onClipUpdated: (clip: ClipItem) => void;
}

export default function HookPanel({
  jobId,
  clip,
  draftHook,
  onDraftChange,
  onClipUpdated,
}: HookPanelProps) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleApply = async () => {
    if (!draftHook.text.trim()) {
      setError("Escribe un texto para el Hook.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/hook", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          job_id: jobId,
          clip_index: clip.index,
          hook: draftHook,
        }),
      });
      const data = (await res.json()) as { clip?: ClipItem; error?: string };
      if (!res.ok || !data.clip) throw new Error(data.error || "No se pudo aplicar el Hook");
      onClipUpdated(data.clip);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error aplicando Hook");
    } finally {
      setSaving(false);
    }
  };

  const handleRemove = async () => {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/hook/remove", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ job_id: jobId, clip_index: clip.index }),
      });
      const data = (await res.json()) as { clip?: ClipItem; error?: string };
      if (!res.ok || !data.clip) throw new Error(data.error || "Error quitando Hook");
      onClipUpdated(data.clip);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error quitando Hook");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      <div>
        <label className="block text-xs font-medium text-zinc-400 mb-1.5">
          Texto del gancho (Hook)
        </label>
        <textarea
          rows={3}
          value={draftHook.text}
          onChange={(e) => onDraftChange({ ...draftHook, text: e.target.value })}
          placeholder="Ej. Nadie esperaba esta jugada..."
          className="w-full rounded-lg border border-zinc-800 bg-[#09090B] px-3 py-2 text-xs text-zinc-100 focus:outline-none focus:border-[#E5A93C] resize-none"
        />
      </div>

      {/* 7 OpenShorts Hook Styles */}
      <div>
        <p className="text-xs font-medium text-zinc-400 mb-2">Estilo visual</p>
        <div className="grid grid-cols-3 gap-1.5">
          {HOOK_STYLE_OPTIONS.map((s) => (
            <button
              key={s.value}
              type="button"
              onClick={() => onDraftChange({ ...draftHook, style: s.value as HookStyle })}
              className={`p-2 rounded-md border text-center text-[11px] transition-colors ${
                (draftHook.style || "pill") === s.value
                  ? "border-[#E5A93C] bg-[#E5A93C]/10 text-zinc-100"
                  : "border-zinc-800 bg-[#09090B] text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <span
                className="block rounded px-1.5 py-0.5 text-xs font-bold mb-1"
                style={{
                  backgroundColor: s.box,
                  color: s.text,
                  border: s.outline ? "1px solid rgba(255,255,255,0.25)" : undefined,
                }}
              >
                Aa
              </span>
              <span className="truncate block">{s.label}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Typeface */}
      <div>
        <p className="text-xs font-medium text-zinc-400 mb-2">Tipografía</p>
        <div className="grid grid-cols-3 gap-1.5">
          {HOOK_FONT_OPTIONS.map((f) => (
            <button
              key={f.value}
              type="button"
              onClick={() => onDraftChange({ ...draftHook, font: f.value as HookFont })}
              className={`py-2 px-2 rounded-md border text-xs transition-colors ${
                (draftHook.font || "montserrat") === f.value
                  ? "border-[#E5A93C] bg-[#E5A93C]/10 text-zinc-100"
                  : "border-zinc-800 bg-[#09090B] text-zinc-400 hover:text-zinc-200"
              }`}
              style={{ fontFamily: f.cssFamily }}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {/* Position & Size */}
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="block text-xs font-medium text-zinc-400 mb-1.5">Posición</label>
          <select
            value={draftHook.position}
            onChange={(e) => onDraftChange({ ...draftHook, position: e.target.value as HookPosition })}
            className="w-full rounded-md border border-zinc-800 bg-[#09090B] px-2.5 py-1.5 text-xs text-zinc-100"
          >
            <option value="auto">Automática</option>
            <option value="top">Superior</option>
            <option value="center">Centro</option>
            <option value="bottom">Inferior</option>
          </select>
        </div>

        <div>
          <label className="block text-xs font-medium text-zinc-400 mb-1.5">Tamaño</label>
          <div className="grid grid-cols-3 gap-1">
            {(["S", "M", "L"] as HookSize[]).map((sz) => (
              <button
                key={sz}
                type="button"
                onClick={() => onDraftChange({ ...draftHook, size: sz })}
                className={`py-1.5 rounded border text-xs font-medium ${
                  draftHook.size === sz
                    ? "border-[#E5A93C] bg-[#E5A93C]/10 text-[#E5A93C]"
                    : "border-zinc-800 bg-[#09090B] text-zinc-400"
                }`}
              >
                {sz}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Entrance & Duration */}
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="block text-xs font-medium text-zinc-400 mb-1.5">Animación</label>
          <select
            value={draftHook.entranceAnimation}
            onChange={(e) =>
              onDraftChange({ ...draftHook, entranceAnimation: e.target.value as HookEntrance })
            }
            className="w-full rounded-md border border-zinc-800 bg-[#09090B] px-2.5 py-1.5 text-xs text-zinc-100"
          >
            <option value="spring">Rebote (Spring)</option>
            <option value="slide-up">Deslizar arriba</option>
            <option value="fade">Fundido</option>
            <option value="none">Sin animación</option>
          </select>
        </div>

        <div>
          <label className="block text-xs font-medium text-zinc-400 mb-1.5 font-mono-tabular">
            Duración ({draftHook.displayDurationSec}s)
          </label>
          <input
            type="range"
            min={2}
            max={Math.max(3, Math.ceil(clip.duration))}
            step={0.5}
            value={draftHook.displayDurationSec}
            onChange={(e) =>
              onDraftChange({ ...draftHook, displayDurationSec: Number(e.target.value) })
            }
            className="w-full accent-[#E5A93C]"
          />
        </div>
      </div>

      {error && <p className="text-xs text-red-400">{error}</p>}

      <div className="space-y-2 pt-2 border-t border-zinc-800/80">
        <button
          type="button"
          onClick={handleApply}
          disabled={saving}
          className="w-full py-2.5 px-4 rounded-lg bg-[#E5A93C] hover:bg-[#EEB955] disabled:opacity-50 text-[#09090B] text-xs font-semibold flex items-center justify-center gap-2 transition-colors"
        >
          {saving && <Loader2 size={14} className="animate-spin" />}
          {saving ? "Renderizando Hook..." : "Aplicar Hook al video"}
        </button>

        {clip.hook && (
          <button
            type="button"
            onClick={handleRemove}
            disabled={saving}
            className="w-full py-1.5 text-xs text-zinc-500 hover:text-red-400 flex items-center justify-center gap-1.5 transition-colors"
          >
            <Trash2 size={12} />
            Quitar Hook
          </button>
        )}
      </div>
    </div>
  );
}
