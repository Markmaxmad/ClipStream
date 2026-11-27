import React, { useEffect, useState } from "react";
import { Languages, Loader2, Trash2 } from "lucide-react";
import type { SubtitleAnimation } from "../../remotion/lib/types";
import {
  ANIMATION_TO_EFFECT,
  EFFECT_TO_ANIMATION,
  SUBTITLE_PRESETS,
  SUPPORTED_TRANSLATE_LANGUAGES,
  lineBudget,
  type ClipItem,
  type ClipSubtitleState,
  type SubtitlePreset,
} from "../../types/studio";

interface SubtitlesPanelProps {
  jobId: string;
  clip: ClipItem;
  totalClipsInProject: number;
  draftSubtitles: ClipSubtitleState;
  onDraftChange: (next: ClipSubtitleState) => void;
  onClipUpdated: (clip: ClipItem) => void;
  onAllClipsUpdated: () => void;
}

const FONT_OPTIONS = [
  "Anton",
  "Montserrat ExtraBold",
  "Verdana",
  "Arial",
  "Impact",
  "Georgia",
  "Courier New",
];

export default function SubtitlesPanel({
  jobId,
  clip,
  totalClipsInProject,
  draftSubtitles,
  onDraftChange,
  onClipUpdated,
  onAllClipsUpdated,
}: SubtitlesPanelProps) {
  const [editableText, setEditableText] = useState("");
  const [targetLang, setTargetLang] = useState(draftSubtitles.language || "none");
  const [translating, setTranslating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [bulkSaving, setBulkSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setEditableText(draftSubtitles.captions.map((c) => c.text).join(" "));
    setTargetLang(draftSubtitles.language || "none");
  }, [clip.id, draftSubtitles.language]);

  const applyPreset = (p: SubtitlePreset) => {
    const nextFontSize = p.fontSize ?? draftSubtitles.fontSize;
    const nextOneWord = Boolean(p.oneWord);
    onDraftChange({
      ...draftSubtitles,
      enabled: true,
      presetId: p.id,
      style: p.style,
      effect: p.effect,
      highlightColor: p.highlightColor,
      baseOpacity: p.baseOpacity,
      uppercase: p.uppercase,
      fontName: p.fontName,
      borderWidth: p.borderWidth,
      fontSize: nextFontSize,
      reveal: Boolean(p.reveal),
      shadow: p.shadow ?? 0,
      oneWord: nextOneWord,
      animation: p.style === "karaoke" ? (EFFECT_TO_ANIMATION[p.effect] || "pop") : "none",
      maxChars: lineBudget(p.fontName, nextFontSize, nextOneWord),
    });
  };

  const handleTextEdit = (text: string) => {
    setEditableText(text);
    const words = text.split(/\s+/).filter(Boolean);
    const base = draftSubtitles.originalCaptions.length
      ? draftSubtitles.originalCaptions
      : draftSubtitles.captions;
    if (!words.length || !base.length) {
      onDraftChange({ ...draftSubtitles, captions: [] });
      return;
    }
    const startMs = base[0].startMs;
    const totalMs = Math.max(400, base[base.length - 1].endMs - startMs);
    const step = totalMs / words.length;
    const nextCaptions = words.map((w, i) => ({
      text: w,
      startMs: Math.round(startMs + i * step),
      endMs: Math.round(startMs + (i + 1) * step),
    }));
    onDraftChange({ ...draftSubtitles, enabled: true, captions: nextCaptions });
  };

  const handleTranslate = async () => {
    setTranslating(true);
    setError(null);
    try {
      const res = await fetch("/api/subtitle/translate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          job_id: jobId,
          clip_index: clip.index,
          target_language: targetLang === "none" ? "orig" : targetLang,
          burn: true,
        }),
      });
      const data = (await res.json()) as { clip?: ClipItem; error?: string };
      if (!res.ok || !data.clip) {
        throw new Error(data.error || "No se pudo traducir.");
      }
      setEditableText(data.clip.subtitles.captions.map((c) => c.text).join(" "));
      onDraftChange(data.clip.subtitles);
      onClipUpdated(data.clip);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error traduciendo subtítulos");
    } finally {
      setTranslating(false);
    }
  };

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/subtitle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          job_id: jobId,
          clip_index: clip.index,
          subtitles: draftSubtitles,
        }),
      });
      const data = (await res.json()) as { clip?: ClipItem; error?: string };
      if (!res.ok || !data.clip) throw new Error(data.error || "Error guardando subtítulos");
      onClipUpdated(data.clip);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error guardando subtítulos");
    } finally {
      setSaving(false);
    }
  };

  const handleApplyAll = async () => {
    setBulkSaving(true);
    setError(null);
    try {
      const { captions: _c, originalCaptions: _oc, language: _l, ...stylePatch } = draftSubtitles;
      const res = await fetch("/api/subtitle/apply-all", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ job_id: jobId, stylePatch }),
      });
      if (!res.ok) throw new Error("Error aplicando estilo a todos los clips");
      onAllClipsUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error aplicando a todos");
    } finally {
      setBulkSaving(false);
    }
  };

  const handleRemove = async () => {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/subtitle/remove", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ job_id: jobId, clip_index: clip.index }),
      });
      const data = (await res.json()) as { clip?: ClipItem; error?: string };
      if (!res.ok || !data.clip) throw new Error(data.error || "Error quitando subtítulos");
      onDraftChange(data.clip.subtitles);
      onClipUpdated(data.clip);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error quitando subtítulos");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Automatic Translation Section */}
      <div className="rounded-lg border border-zinc-800 bg-[#09090B] p-3.5 space-y-2.5">
        <div className="flex items-center gap-2 text-xs font-medium text-zinc-200">
          <Languages size={14} className="text-[#E5A93C]" />
          <span>Traducción automática de subtítulos</span>
        </div>
        <div className="flex items-center gap-2">
          <select
            value={targetLang}
            onChange={(e) => setTargetLang(e.target.value)}
            className="flex-1 rounded-md border border-zinc-800 bg-[#111114] px-2.5 py-1.5 text-xs text-zinc-100 focus:outline-none focus:border-[#E5A93C]"
          >
            <option value="orig">Idioma original</option>
            {SUPPORTED_TRANSLATE_LANGUAGES.filter((l) => l.code !== "none").map((lang) => (
              <option key={lang.code} value={lang.code}>
                {lang.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={handleTranslate}
            disabled={translating || !draftSubtitles.captions.length}
            className="px-3 py-1.5 rounded-md bg-[#E5A93C] hover:bg-[#EEB955] disabled:opacity-45 text-[#09090B] text-xs font-semibold transition-colors whitespace-nowrap flex items-center gap-1.5"
          >
            {translating && <Loader2 size={12} className="animate-spin" />}
            {translating ? "Traduciendo..." : "Traducir"}
          </button>
        </div>
      </div>

      {/* Presets */}
      <div>
        <p className="text-xs font-medium text-zinc-400 mb-2">Estilos predefinidos (OpenShorts)</p>
        <div className="grid grid-cols-2 gap-1.5">
          {SUBTITLE_PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => applyPreset(p)}
              className={`px-2.5 py-1.5 rounded-md border text-left text-xs transition-colors flex items-center justify-between ${
                draftSubtitles.presetId === p.id
                  ? "border-[#E5A93C] bg-[#E5A93C]/10 text-zinc-100"
                  : "border-zinc-800 bg-[#09090B] text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <span>{p.label}</span>
              <span
                className="w-2.5 h-2.5 rounded-full shrink-0"
                style={{ backgroundColor: p.highlightColor }}
              />
            </button>
          ))}
        </div>
      </div>

      {/* Text Editor */}
      <div>
        <p className="text-xs font-medium text-zinc-400 mb-1.5">Texto de subtítulos</p>
        <textarea
          rows={3}
          value={editableText}
          onChange={(e) => handleTextEdit(e.target.value)}
          placeholder="Edita o corrige el texto de los subtítulos..."
          className="w-full rounded-lg border border-zinc-800 bg-[#09090B] px-3 py-2 text-xs text-zinc-100 focus:outline-none focus:border-[#E5A93C] resize-none"
        />
      </div>

      {/* Position & Animation */}
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="block text-xs font-medium text-zinc-400 mb-1.5">Posición</label>
          <select
            value={draftSubtitles.position}
            onChange={(e) =>
              onDraftChange({
                ...draftSubtitles,
                position: e.target.value as ClipSubtitleState["position"],
              })
            }
            className="w-full rounded-md border border-zinc-800 bg-[#09090B] px-2.5 py-1.5 text-xs text-zinc-100"
          >
            <option value="top">Arriba</option>
            <option value="middle">Centro</option>
            <option value="bottom">Abajo</option>
          </select>
        </div>

        <div>
          <label className="block text-xs font-medium text-zinc-400 mb-1.5">Animación</label>
          <select
            value={draftSubtitles.animation}
            onChange={(e) => {
              const anim = e.target.value as SubtitleAnimation;
              onDraftChange({
                ...draftSubtitles,
                animation: anim,
                effect: ANIMATION_TO_EFFECT[anim] || "none",
              });
            }}
            className="w-full rounded-md border border-zinc-800 bg-[#09090B] px-2.5 py-1.5 text-xs text-zinc-100"
          >
            <option value="pop">Pop</option>
            <option value="karaoke">Karaoke Caja</option>
            <option value="word-highlight">Brillo palabra</option>
            <option value="none">Estático</option>
          </select>
        </div>
      </div>

      {/* Font & Size */}
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="block text-xs font-medium text-zinc-400 mb-1.5">Tipografía</label>
          <select
            value={draftSubtitles.fontName}
            onChange={(e) => {
              const fn = e.target.value;
              onDraftChange({
                ...draftSubtitles,
                fontName: fn,
                maxChars: lineBudget(fn, draftSubtitles.fontSize, draftSubtitles.oneWord),
              });
            }}
            className="w-full rounded-md border border-zinc-800 bg-[#09090B] px-2.5 py-1.5 text-xs text-zinc-100"
          >
            {FONT_OPTIONS.map((f) => (
              <option key={f} value={f}>
                {f}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-xs font-medium text-zinc-400 mb-1.5 font-mono-tabular">
            Tamaño ({draftSubtitles.fontSize}px)
          </label>
          <input
            type="range"
            min={24}
            max={64}
            value={draftSubtitles.fontSize}
            onChange={(e) => {
              const fs = Number(e.target.value);
              onDraftChange({
                ...draftSubtitles,
                fontSize: fs,
                maxChars: lineBudget(draftSubtitles.fontName, fs, draftSubtitles.oneWord),
              });
            }}
            className="w-full accent-[#E5A93C]"
          />
        </div>
      </div>

      {/* Colors */}
      <div className="grid grid-cols-3 gap-2">
        <label className="flex items-center gap-2 rounded-md border border-zinc-800 bg-[#09090B] px-2.5 py-1.5 text-xs text-zinc-300 cursor-pointer">
          <input
            type="color"
            value={draftSubtitles.fontColor}
            onChange={(e) => onDraftChange({ ...draftSubtitles, fontColor: e.target.value })}
            className="w-4 h-4 bg-transparent border-0 cursor-pointer"
          />
          Texto
        </label>
        <label className="flex items-center gap-2 rounded-md border border-zinc-800 bg-[#09090B] px-2.5 py-1.5 text-xs text-zinc-300 cursor-pointer">
          <input
            type="color"
            value={draftSubtitles.highlightColor}
            onChange={(e) => onDraftChange({ ...draftSubtitles, highlightColor: e.target.value })}
            className="w-4 h-4 bg-transparent border-0 cursor-pointer"
          />
          Resalte
        </label>
        <label className="flex items-center gap-2 rounded-md border border-zinc-800 bg-[#09090B] px-2.5 py-1.5 text-xs text-zinc-300 cursor-pointer">
          <input
            type="color"
            value={draftSubtitles.borderColor}
            onChange={(e) => onDraftChange({ ...draftSubtitles, borderColor: e.target.value })}
            className="w-4 h-4 bg-transparent border-0 cursor-pointer"
          />
          Borde
        </label>
      </div>

      {/* Toggles */}
      <div className="space-y-2 text-xs text-zinc-300">
        <label className="flex items-center justify-between cursor-pointer">
          <span>Mayúsculas</span>
          <input
            type="checkbox"
            checked={draftSubtitles.uppercase}
            onChange={(e) => onDraftChange({ ...draftSubtitles, uppercase: e.target.checked })}
            className="accent-[#E5A93C]"
          />
        </label>
        <label className="flex items-center justify-between cursor-pointer">
          <span>Una palabra por línea</span>
          <input
            type="checkbox"
            checked={draftSubtitles.oneWord}
            onChange={(e) => {
              const ow = e.target.checked;
              onDraftChange({
                ...draftSubtitles,
                oneWord: ow,
                maxChars: lineBudget(draftSubtitles.fontName, draftSubtitles.fontSize, ow),
              });
            }}
            className="accent-[#E5A93C]"
          />
        </label>
        <label className="flex items-center justify-between cursor-pointer">
          <span>Fondo de caja</span>
          <input
            type="checkbox"
            checked={draftSubtitles.bgOpacity > 0}
            onChange={(e) =>
              onDraftChange({ ...draftSubtitles, bgOpacity: e.target.checked ? 0.65 : 0 })
            }
            className="accent-[#E5A93C]"
          />
        </label>
      </div>

      {error && <p className="text-xs text-red-400">{error}</p>}

      {/* Action Buttons */}
      <div className="space-y-2 pt-2 border-t border-zinc-800/80">
        <button
          type="button"
          onClick={handleSave}
          disabled={saving}
          className="w-full py-2.5 px-4 rounded-lg bg-[#E5A93C] hover:bg-[#EEB955] disabled:opacity-50 text-[#09090B] text-xs font-semibold flex items-center justify-center gap-2 transition-colors"
        >
          {saving && <Loader2 size={14} className="animate-spin" />}
          {saving ? "Renderizando subtítulos..." : "Aplicar a este clip"}
        </button>

        {totalClipsInProject > 1 && (
          <button
            type="button"
            onClick={handleApplyAll}
            disabled={bulkSaving}
            className="w-full py-2 px-3 rounded-lg border border-zinc-700 hover:border-zinc-500 text-xs text-zinc-200 flex items-center justify-center gap-2 transition-colors"
          >
            {bulkSaving && <Loader2 size={13} className="animate-spin" />}
            Aplicar estilo a todos ({totalClipsInProject} clips)
          </button>
        )}

        {draftSubtitles.enabled && (
          <button
            type="button"
            onClick={handleRemove}
            disabled={saving}
            className="w-full py-1.5 text-xs text-zinc-500 hover:text-red-400 flex items-center justify-center gap-1.5 transition-colors"
          >
            <Trash2 size={12} />
            Quitar subtítulos de este clip
          </button>
        )}
      </div>
    </div>
  );
}
