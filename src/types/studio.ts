import type {
  AspectRatio,
  CaptionWord,
  EffectsConfig,
  HookConfig,
  HookFont,
  HookStyle,
  SubtitleAnimation,
  SubtitleConfig,
} from "../remotion/lib/types.ts";

export interface SegmentRange {
  start: number;
  end: number;
}

export interface TranscriptWord {
  w: string;
  s: number;
  e: number;
}

export interface SceneItem {
  index: number;
  start: number;
  end: number;
  centerX: number;
  split?: {
    top: { x: number };
    bottom: { x: number };
  } | null;
  thumbnailUrl: string;
}

export type FramingMode = "auto" | "track" | "full" | "split";

export interface ClipSubtitleState {
  enabled: boolean;
  language: string;
  translatedFrom?: string;
  captions: CaptionWord[];
  originalCaptions: CaptionWord[];
  position: "top" | "middle" | "bottom";
  fontSize: number;
  fontName: string;
  fontColor: string;
  highlightColor: string;
  borderColor: string;
  borderWidth: number;
  bgColor: string;
  bgOpacity: number;
  animation: SubtitleAnimation;
  style: "karaoke" | "classic";
  effect: "none" | "glow" | "pop" | "box" | "highlight";
  baseOpacity: number;
  uppercase: boolean;
  reveal: boolean;
  shadow: number;
  oneWord: boolean;
  presetId: string;
  maxChars: number;
  maxDuration: number;
}

export interface ClipItem {
  id: string;
  index: number;
  title: string;
  reason: string;
  predictedScore: number;
  duration: number;
  aspectRatio: AspectRatio;
  framing: FramingMode;
  currentFile: string;
  rawFile: string;
  videoUrl: string;
  rawVideoUrl: string;
  segments: SegmentRange[];
  canonical: SegmentRange;
  transcriptWords: TranscriptWord[];
  subtitles: ClipSubtitleState;
  hook: HookConfig | null;
  effects: EffectsConfig | null;
  scenes: SceneItem[];
  updatedAt: string;
}

export type JobStage =
  | "queued"
  | "downloading"
  | "probing"
  | "transcribing"
  | "analyzing_moments"
  | "tracking_faces"
  | "cutting_clips"
  | "subtitling"
  | "completed"
  | "failed";

export interface JobConfig {
  durationPreset: "15-30" | "30-60" | "60-90" | "auto";
  clipCount: number;
  aspectRatio: AspectRatio;
  framingMode: FramingMode;
  subtitlePreset: string;
  sourceLanguage: string;
  translateTo: string;
  autoHook: boolean;
}

export interface ProjectJob {
  id: string;
  name: string;
  sourceType: "upload" | "url";
  sourceName: string;
  sourceUrl?: string;
  sourceFile: string;
  sourceStreamUrl: string;
  sourceDuration: number;
  sourceWidth: number;
  sourceHeight: number;
  status: "queued" | "processing" | "completed" | "failed";
  stage: JobStage;
  progress: number;
  message: string;
  error?: string;
  config: JobConfig;
  transcriptWords: TranscriptWord[];
  clips: ClipItem[];
  createdAt: string;
  updatedAt: string;
}

export interface SubtitlePreset {
  id: string;
  label: string;
  style: "karaoke" | "classic";
  effect: "none" | "glow" | "pop" | "box" | "highlight";
  highlightColor: string;
  baseOpacity: number;
  uppercase: boolean;
  fontName: string;
  borderWidth: number;
  fontSize?: number;
  reveal?: boolean;
  shadow?: number;
  oneWord?: boolean;
}

export const SUBTITLE_PRESETS: SubtitlePreset[] = [
  { id: "default", label: "Default", style: "karaoke", effect: "pop", highlightColor: "#FFE500", baseOpacity: 1.0, uppercase: true, fontName: "Anton", borderWidth: 4, fontSize: 44, reveal: false, shadow: 0 },
  { id: "shorts", label: "Shorts Pop", style: "karaoke", effect: "pop", highlightColor: "#FF0000", baseOpacity: 0.7, uppercase: false, fontName: "Verdana", borderWidth: 2 },
  { id: "gold", label: "Gold Glow", style: "karaoke", effect: "glow", highlightColor: "#FFD700", baseOpacity: 0.6, uppercase: false, fontName: "Verdana", borderWidth: 2 },
  { id: "neon", label: "Neon", style: "karaoke", effect: "glow", highlightColor: "#00FF88", baseOpacity: 0.55, uppercase: false, fontName: "Verdana", borderWidth: 2 },
  { id: "cyber", label: "Cyber", style: "karaoke", effect: "glow", highlightColor: "#00FFFF", baseOpacity: 0.5, uppercase: false, fontName: "Verdana", borderWidth: 2 },
  { id: "karaoke", label: "Karaoke", style: "karaoke", effect: "none", highlightColor: "#FF6B6B", baseOpacity: 0.6, uppercase: false, fontName: "Verdana", borderWidth: 2 },
  { id: "minimal", label: "Minimal", style: "karaoke", effect: "none", highlightColor: "#FFFFFF", baseOpacity: 0.65, uppercase: false, fontName: "Verdana", borderWidth: 1 },
  { id: "beast", label: "Beast", style: "karaoke", effect: "pop", highlightColor: "#FFD700", baseOpacity: 1.0, uppercase: true, fontName: "Impact", borderWidth: 3 },
  { id: "boxed", label: "Boxed", style: "karaoke", effect: "box", highlightColor: "#7C3AED", baseOpacity: 0.85, uppercase: false, fontName: "Verdana", borderWidth: 2 },
  { id: "classic", label: "Classic", style: "classic", effect: "none", highlightColor: "#FFD700", baseOpacity: 1.0, uppercase: false, fontName: "Verdana", borderWidth: 2 },
];

export const HOOK_STYLE_OPTIONS: {
  value: HookStyle;
  label: string;
  box: string;
  text: string;
  outline?: boolean;
}[] = [
  { value: "pill", label: "Pill", box: "#FFFFFF", text: "#000000" },
  { value: "classic", label: "Clásico", box: "#FFFFFF", text: "#000000" },
  { value: "dark", label: "Oscuro", box: "#121214", text: "#FFFFFF" },
  { value: "yellow", label: "Amarillo", box: "#FFD600", text: "#000000" },
  { value: "red", label: "Rojo", box: "#DC2626", text: "#FFFFFF" },
  { value: "outline", label: "Contorno", box: "transparent", text: "#FFFFFF", outline: true },
  { value: "outline_yellow", label: "Amarillo Borde", box: "transparent", text: "#FFD600", outline: true },
];

export const HOOK_FONT_OPTIONS: { value: HookFont; label: string; cssFamily: string }[] = [
  { value: "montserrat", label: "Montserrat", cssFamily: "'Montserrat-ExtraBold', sans-serif" },
  { value: "anton", label: "Anton", cssFamily: "'Anton-Regular', Impact, sans-serif" },
  { value: "serif", label: "Noto Serif", cssFamily: "'NotoSerif-Bold', Georgia, serif" },
];

export const SUPPORTED_TRANSLATE_LANGUAGES: { code: string; label: string }[] = [
  { code: "none", label: "Sin traducción (idioma original)" },
  { code: "es", label: "Español" },
  { code: "en", label: "English" },
  { code: "pt", label: "Português" },
  { code: "fr", label: "Français" },
  { code: "de", label: "Deutsch" },
  { code: "it", label: "Italiano" },
  { code: "ja", label: "日本語 (Japonés)" },
  { code: "ko", label: "한국어 (Coreano)" },
  { code: "ar", label: "العربية (Árabe)" },
  { code: "zh", label: "中文 (Chino)" },
];

export function lineBudget(fontName: string, fontSize: number, oneWord = false): number {
  if (oneWord) return 1;
  const factor = fontName === "Anton" ? 1.15 : fontName === "Impact" ? 1.1 : 1.0;
  return Math.max(10, Math.round((20 * (38 / Math.max(fontSize, 18))) / factor));
}

export function luminance(hex: string): number {
  const m = /^#?([0-9a-fA-F]{6})$/.exec(hex || "");
  if (!m) return 1;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
}

export const PREVIEW_PX_PER_UNIT = 1080 / 320;
export const EFFECT_TO_ANIMATION: Record<string, SubtitleAnimation> = {
  none: "none",
  glow: "word-highlight",
  pop: "pop",
  box: "karaoke",
  highlight: "word-highlight",
};
export const ANIMATION_TO_EFFECT: Record<SubtitleAnimation, "none" | "glow" | "pop" | "box" | "highlight"> = {
  none: "none",
  "word-highlight": "glow",
  pop: "pop",
  karaoke: "box",
};
