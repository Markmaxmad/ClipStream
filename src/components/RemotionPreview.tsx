import React, { useMemo } from "react";
import { Player } from "@remotion/player";
import { ShortVideo } from "../remotion/compositions/ShortVideo";
import {
  ASPECT_DIMENSIONS,
  type AspectRatio,
  type EffectsConfig,
  type HookConfig,
  type SubtitleConfig,
} from "../remotion/lib/types";

interface RemotionPreviewProps {
  videoUrl: string;
  durationInSeconds?: number;
  aspectRatio?: AspectRatio;
  subtitles?: SubtitleConfig | null;
  hook?: HookConfig | null;
  effects?: EffectsConfig | null;
  className?: string;
}

/**
 * Port of OpenShorts RemotionPreview.jsx wrapping @remotion/player for live composition preview.
 */
export default function RemotionPreview({
  videoUrl,
  durationInSeconds = 30,
  aspectRatio = "9:16",
  subtitles = null,
  hook = null,
  effects = null,
  className = "",
}: RemotionPreviewProps) {
  const fps = 30;
  const durationInFrames = Math.max(1, Math.round(durationInSeconds * fps));
  const dims = ASPECT_DIMENSIONS[aspectRatio] ?? ASPECT_DIMENSIONS["9:16"];

  const inputProps = useMemo(
    () => ({
      videoUrl,
      durationInFrames,
      fps,
      width: dims.width,
      height: dims.height,
      subtitles,
      hook,
      effects,
    }),
    [videoUrl, durationInFrames, dims.width, dims.height, subtitles, hook, effects]
  );

  return (
    <div className={`w-full h-full ${className}`}>
      <Player
        component={ShortVideo}
        inputProps={inputProps}
        durationInFrames={durationInFrames}
        fps={fps}
        compositionWidth={dims.width}
        compositionHeight={dims.height}
        style={{ width: "100%", height: "100%" }}
        controls
        loop
      />
    </div>
  );
}
