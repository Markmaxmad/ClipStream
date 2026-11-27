import { z } from "zod";

export interface CaptionWord {
  text: string;
  startMs: number;
  endMs: number;
}

export type SubtitlePosition = "top" | "middle" | "bottom";
export type SubtitleAnimation = "none" | "word-highlight" | "pop" | "karaoke";

export interface SubtitleStyle {
  fontFamily: string;
  fontSize: number;
  fontColor: string;
  highlightColor: string;
  borderColor: string;
  borderWidth: number;
  bgColor: string;
  bgOpacity: number;
  animation: SubtitleAnimation;
  baseOpacity?: number;
  uppercase?: boolean;
  reveal?: boolean;
  shadow?: number;
  highlightTextColor?: string;
}

export interface SubtitleConfig {
  captions: CaptionWord[];
  position: SubtitlePosition;
  style: SubtitleStyle;
  maxChars?: number;
  maxDurationMs?: number;
}

export type HookPosition = "auto" | "top" | "center" | "bottom";
export type HookSize = "S" | "M" | "L";
export type HookEntrance = "spring" | "fade" | "slide-up" | "none";
export type HookStyle =
  | "pill"
  | "classic"
  | "dark"
  | "yellow"
  | "red"
  | "outline"
  | "outline_yellow";
export type HookFont = "montserrat" | "anton" | "serif";

export interface HookConfig {
  text: string;
  position: HookPosition;
  size: HookSize;
  style?: HookStyle;
  font?: HookFont;
  entranceAnimation: HookEntrance;
  displayDurationSec: number;
}

export interface EffectSegment {
  startSec: number;
  endSec: number;
  zoom: number;
  zoomCenterX: number;
  zoomCenterY: number;
  brightness: number;
  contrast: number;
  saturate: number;
}

export interface EffectsConfig {
  segments: EffectSegment[];
}

export interface ShortVideoProps {
  videoUrl: string;
  durationInFrames: number;
  fps: number;
  width: number;
  height: number;
  subtitles: SubtitleConfig | null;
  hook: HookConfig | null;
  effects: EffectsConfig | null;
}

export const captionWordSchema = z.object({
  text: z.string(),
  startMs: z.number(),
  endMs: z.number(),
});

export const subtitleStyleSchema = z.object({
  fontFamily: z.string(),
  fontSize: z.number(),
  fontColor: z.string(),
  highlightColor: z.string(),
  borderColor: z.string(),
  borderWidth: z.number(),
  bgColor: z.string(),
  bgOpacity: z.number().min(0).max(1),
  animation: z.enum(["none", "word-highlight", "pop", "karaoke"]),
});

export const subtitleConfigSchema = z.object({
  captions: z.array(captionWordSchema),
  position: z.enum(["top", "middle", "bottom"]),
  style: subtitleStyleSchema,
});

export const hookConfigSchema = z.object({
  text: z.string(),
  position: z.enum(["auto", "top", "center", "bottom"]),
  size: z.enum(["S", "M", "L"]),
  style: z
    .enum(["pill", "classic", "dark", "yellow", "red", "outline", "outline_yellow"])
    .default("pill"),
  font: z.enum(["montserrat", "anton", "serif"]).optional(),
  entranceAnimation: z.enum(["spring", "fade", "slide-up", "none"]),
  displayDurationSec: z.number().positive(),
});

export const effectSegmentSchema = z.object({
  startSec: z.number().min(0),
  endSec: z.number().positive(),
  zoom: z.number().min(0.5).max(3),
  zoomCenterX: z.number().min(0).max(1),
  zoomCenterY: z.number().min(0).max(1),
  brightness: z.number().min(0).max(3),
  contrast: z.number().min(0).max(3),
  saturate: z.number().min(0).max(3),
});

export const effectsConfigSchema = z.object({
  segments: z.array(effectSegmentSchema),
});

export type AspectRatio = "9:16" | "4:5" | "1:1" | "16:9";

export const ASPECT_DIMENSIONS: Record<AspectRatio, { width: number; height: number; label: string }> = {
  "9:16": { width: 1080, height: 1920, label: "9:16 Vertical (TikTok / Reels / Shorts)" },
  "4:5": { width: 1080, height: 1350, label: "4:5 Retrato (Instagram / Facebook)" },
  "1:1": { width: 1080, height: 1080, label: "1:1 Cuadrado" },
  "16:9": { width: 1920, height: 1080, label: "16:9 Horizontal" },
};
