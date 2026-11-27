import fs from "node:fs/promises";
import { GoogleGenAI, Type } from "@google/genai";
import type { CaptionWord } from "../src/remotion/lib/types.ts";
import type { TranscriptWord } from "../src/types/studio.ts";

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === "MY_GEMINI_API_KEY") {
    throw new Error("GEMINI_API_KEY no está configurada en los secretos del servidor.");
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
}

export interface DetectedClipCandidate {
  start: number;
  end: number;
  title: string;
  reason: string;
  predictedScore: number;
  hookSuggestion: string;
}

export interface SceneTrackingAnalysis {
  index: number;
  centerX: number;
  hasSplitLayout: boolean;
  topCenterX: number;
  bottomCenterX: number;
}

/**
 * Transcribes audio with word-level timestamps using Gemini.
 * Combines gemini-3.5-transcribe / gemini-4-hydrogen multimodal audio processing.
 */
export async function transcribeAudioWithWords(
  audioPath: string,
  totalDurationSec: number
): Promise<TranscriptWord[]> {
  const ai = getAiClient();
  const buf = await fs.readFile(audioPath);

  // Use inlineData for files <= 18MB, otherwise Gemini Files API
  let audioPart:
    | { inlineData: { mimeType: string; data: string } }
    | { fileData: { fileUri: string; mimeType: string } };

  if (buf.byteLength <= 18 * 1024 * 1024) {
    audioPart = {
      inlineData: {
        mimeType: "audio/mp3",
        data: buf.toString("base64"),
      },
    };
  } else {
    const uploaded = await ai.files.upload({
      file: audioPath,
      config: { mimeType: "audio/mp3" },
    });
    if (!uploaded.uri) throw new Error("Error subiendo audio a Gemini Files API.");
    audioPart = {
      fileData: {
        fileUri: uploaded.uri,
        mimeType: "audio/mp3",
      },
    };
  }

  // First get verbatim transcript via gemini-3.5-transcribe for maximum accuracy
  let verbatimText = "";
  try {
    const txRes = await ai.models.generateContent({
      model: "gemini-3.5-transcribe",
      contents: {
        parts: [
          audioPart,
          { text: "Transcribe this audio accurately in its original spoken language." },
        ],
      },
    });
    verbatimText = (txRes.text || "").trim();
  } catch {
    verbatimText = "";
  }

  // Then obtain timestamped phrase segments via gemini-4-hydrogen structured JSON
  const segRes = await ai.models.generateContent({
    model: "gemini-4-hydrogen",
    contents: {
      parts: [
        audioPart,
        {
          text:
            `Listen to the entire audio (duration ${totalDurationSec.toFixed(1)}s) and break the speech into short chronological timestamped phrase segments (each 2 to 6 words long).` +
            (verbatimText ? ` Use this verbatim transcript as reference for exact spelling: "${verbatimText.slice(0, 6000)}"` : "") +
            ` Return accurate startSec and endSec timestamps in seconds within [0, ${totalDurationSec.toFixed(2)}]. If there is no speech, return an empty array.`,
        },
      ],
    },
    config: {
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            text: { type: Type.STRING },
            startSec: { type: Type.NUMBER },
            endSec: { type: Type.NUMBER },
          },
          required: ["text", "startSec", "endSec"],
        },
      },
    },
  });

  const rawSegments = JSON.parse((segRes.text || "[]").trim()) as Array<{
    text: string;
    startSec: number;
    endSec: number;
  }>;

  const words: TranscriptWord[] = [];
  for (const seg of rawSegments) {
    const tokens = (seg.text || "").trim().split(/\s+/).filter(Boolean);
    if (!tokens.length) continue;
    const s = Math.max(0, Math.min(totalDurationSec, Number(seg.startSec) || 0));
    const e = Math.max(s + 0.15, Math.min(totalDurationSec, Number(seg.endSec) || s + 1));
    const step = (e - s) / tokens.length;
    for (let i = 0; i < tokens.length; i++) {
      const ws = Math.round((s + i * step) * 1000) / 1000;
      const we = Math.round((s + (i + 1) * step) * 1000) / 1000;
      words.push({ w: tokens[i], s: ws, e: Math.max(ws + 0.05, we) });
    }
  }

  return words.sort((a, b) => a.s - b.s);
}

/**
 * Port of OpenShorts clip_selection.py windowed viral clip selection.
 * Uses transcript words when available, or sampled keyframes for silent gameplay videos.
 */
export async function selectViralClips(opts: {
  transcriptWords: TranscriptWord[];
  sampleFrames: Array<{ timeSec: number; path: string }>;
  durationSec: number;
  durationPreset: "15-30" | "30-60" | "60-90" | "auto";
  clipCount: number;
}): Promise<DetectedClipCandidate[]> {
  const { transcriptWords, sampleFrames, durationSec, durationPreset, clipCount } = opts;
  const ai = getAiClient();

  const [minClipSec, maxClipSec] =
    durationPreset === "15-30"
      ? [15, 30]
      : durationPreset === "30-60"
      ? [28, 60]
      : durationPreset === "60-90"
      ? [55, 90]
      : [18, 60];

  const effectiveMax = Math.min(maxClipSec, Math.max(8, durationSec));
  const effectiveMin = Math.min(minClipSec, Math.max(4, effectiveMax * 0.5));

  const transcriptLines: string[] = [];
  for (let i = 0; i < transcriptWords.length; i += 12) {
    const slice = transcriptWords.slice(i, i + 12);
    if (!slice.length) continue;
    const s = slice[0].s.toFixed(1);
    const e = slice[slice.length - 1].e.toFixed(1);
    transcriptLines.push(`[${s}s - ${e}s] ${slice.map((w) => w.w).join(" ")}`);
  }

  const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
  for (const frame of sampleFrames.slice(0, 8)) {
    const imgBuf = await fs.readFile(frame.path);
    parts.push({ text: `Frame at ${frame.timeSec}s:` });
    parts.push({ inlineData: { mimeType: "image/jpeg", data: imgBuf.toString("base64") } });
  }

  parts.push({
    text:
      `You are OpenShorts AI Viral Clip Editor for streamers (TikTok, Reels, YouTube Shorts).\n` +
      `Video total duration: ${durationSec.toFixed(2)}s.\n` +
      `Target number of clips: ${clipCount} (return up to ${clipCount} best non-overlapping clips, at least 1).\n` +
      `Target clip duration: between ${effectiveMin.toFixed(0)}s and ${effectiveMax.toFixed(0)}s (or full video if video is shorter).\n` +
      (transcriptLines.length
        ? `Transcript with timestamps:\n${transcriptLines.join("\n").slice(0, 14000)}\n`
        : `No clear speech transcript; select the strongest visual/action moments from the frames and duration.\n`) +
      `For each clip return:\n` +
      `- start: start time in seconds\n` +
      `- end: end time in seconds\n` +
      `- title: catchy short Spanish title (4-8 words)\n` +
      `- reason: why this streamer moment works as a short clip (Spanish)\n` +
      `- predictedScore: viral score 1-100\n` +
      `- hookSuggestion: punchy 4-7 word on-screen hook text in Spanish`,
  });

  const res = await ai.models.generateContent({
    model: "gemini-4-hydrogen",
    contents: { parts },
    config: {
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            start: { type: Type.NUMBER },
            end: { type: Type.NUMBER },
            title: { type: Type.STRING },
            reason: { type: Type.STRING },
            predictedScore: { type: Type.NUMBER },
            hookSuggestion: { type: Type.STRING },
          },
          required: ["start", "end", "title", "reason", "predictedScore", "hookSuggestion"],
        },
      },
    },
  });

  const parsed = JSON.parse((res.text || "[]").trim()) as DetectedClipCandidate[];
  const sanitized = parsed
    .map((c) => {
      const start = Math.max(0, Math.min(durationSec - 2, Number(c.start) || 0));
      let end = Math.max(start + 2, Math.min(durationSec, Number(c.end) || start + effectiveMin));
      if (end - start > effectiveMax + 10) {
        end = Math.min(durationSec, start + effectiveMax);
      }
      return {
        start: Math.round(start * 100) / 100,
        end: Math.round(end * 100) / 100,
        title: (c.title || "Momento destacado").trim(),
        reason: (c.reason || "Momento clave del directo").trim(),
        predictedScore: Math.max(1, Math.min(100, Math.round(Number(c.predictedScore) || 82))),
        hookSuggestion: (c.hookSuggestion || "No te pierdas este momento").trim(),
      };
    })
    .sort((a, b) => b.predictedScore - a.predictedScore)
    .slice(0, clipCount)
    .sort((a, b) => a.start - b.start);

  if (!sanitized.length) {
    const end = Math.min(durationSec, effectiveMax);
    return [
      {
        start: 0,
        end: Math.round(end * 100) / 100,
        title: "Momento principal del directo",
        reason: "Selección automática del tramo inicial",
        predictedScore: 80,
        hookSuggestion: "Mira lo que pasó en directo",
      },
    ];
  }

  return sanitized;
}

/**
 * Gemini Vision face tracking & streamer webcam/gameplay split detection per scene.
 */
export async function analyzeScenesFaceTracking(
  sceneFrames: Array<{ index: number; thumbnailPath: string }>
): Promise<SceneTrackingAnalysis[]> {
  if (!sceneFrames.length) return [];
  const ai = getAiClient();

  const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
  for (const sc of sceneFrames) {
    const imgBuf = await fs.readFile(sc.thumbnailPath);
    parts.push({ text: `Scene index ${sc.index}:` });
    parts.push({ inlineData: { mimeType: "image/jpeg", data: imgBuf.toString("base64") } });
  }
  parts.push({
    text:
      "Analyze each scene thumbnail for vertical reframing (OpenShorts face tracking).\n" +
      "For each scene index, determine:\n" +
      "- centerX: normalized horizontal center [0.15..0.85] of the main speaker's face or primary subject.\n" +
      "- hasSplitLayout: true ONLY if there is a clear streamer picture-in-picture webcam overlay over gameplay/screen share, false otherwise.\n" +
      "- topCenterX: normalized X center [0.15..0.85] of the webcam facecam if hasSplitLayout is true (else 0.5).\n" +
      "- bottomCenterX: normalized X center [0.15..0.85] of the main gameplay action if hasSplitLayout is true (else 0.5).",
  });

  const res = await ai.models.generateContent({
    model: "gemini-4-hydrogen",
    contents: { parts },
    config: {
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            index: { type: Type.INTEGER },
            centerX: { type: Type.NUMBER },
            hasSplitLayout: { type: Type.BOOLEAN },
            topCenterX: { type: Type.NUMBER },
            bottomCenterX: { type: Type.NUMBER },
          },
          required: ["index", "centerX", "hasSplitLayout", "topCenterX", "bottomCenterX"],
        },
      },
    },
  });

  const rows = JSON.parse((res.text || "[]").trim()) as SceneTrackingAnalysis[];
  return rows.map((r) => ({
    index: r.index,
    centerX: Math.max(0.15, Math.min(0.85, Number(r.centerX) || 0.5)),
    hasSplitLayout: Boolean(r.hasSplitLayout),
    topCenterX: Math.max(0.15, Math.min(0.85, Number(r.topCenterX) || 0.5)),
    bottomCenterX: Math.max(0.15, Math.min(0.85, Number(r.bottomCenterX) || 0.5)),
  }));
}

/**
 * Automatic subtitle translation preserving phrase timing blocks and redistributing word timestamps.
 */
export async function translateCaptions(
  captions: CaptionWord[],
  targetLanguageCode: string
): Promise<CaptionWord[]> {
  if (!captions.length || !targetLanguageCode || targetLanguageCode === "none") {
    return captions;
  }

  const LANG_NAMES: Record<string, string> = {
    es: "Spanish",
    en: "English",
    pt: "Portuguese",
    fr: "French",
    de: "German",
    it: "Italian",
    ja: "Japanese",
    ko: "Korean",
    ar: "Arabic",
    zh: "Chinese (Simplified)",
  };
  const targetName = LANG_NAMES[targetLanguageCode] || targetLanguageCode;

  // Group into short phrase chunks (6-8 words) so translation preserves natural grammar & exact timing windows
  const chunks: Array<{ startMs: number; endMs: number; text: string }> = [];
  for (let i = 0; i < captions.length; i += 7) {
    const slice = captions.slice(i, i + 7);
    if (!slice.length) continue;
    chunks.push({
      startMs: slice[0].startMs,
      endMs: slice[slice.length - 1].endMs,
      text: slice.map((w) => w.text).join(" "),
    });
  }

  const ai = getAiClient();
  const res = await ai.models.generateContent({
    model: "gemini-4-hydrogen",
    contents:
      `Translate each subtitle phrase naturally and concisely for short-form video captions into ${targetName}. ` +
      `Return an array of exact length ${chunks.length} with the translated text for each item in order.\n` +
      JSON.stringify(chunks.map((c, idx) => ({ idx, text: c.text }))),
    config: {
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            idx: { type: Type.INTEGER },
            translatedText: { type: Type.STRING },
          },
          required: ["idx", "translatedText"],
        },
      },
    },
  });

  const translatedRows = JSON.parse((res.text || "[]").trim()) as Array<{
    idx: number;
    translatedText: string;
  }>;

  const outCaptions: CaptionWord[] = [];
  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    const row = translatedRows.find((r) => r.idx === i);
    const text = (row?.translatedText || chunk.text).trim();
    const words = text.split(/\s+/).filter(Boolean);
    if (!words.length) continue;
    const totalMs = Math.max(200, chunk.endMs - chunk.startMs);
    const step = totalMs / words.length;
    for (let w = 0; w < words.length; w++) {
      const startMs = Math.round(chunk.startMs + w * step);
      const endMs = Math.round(chunk.startMs + (w + 1) * step);
      outCaptions.push({
        text: words[w],
        startMs,
        endMs: Math.max(startMs + 80, endMs),
      });
    }
  }

  return outCaptions;
}
