import { ShortVideo } from "../remotion/compositions/ShortVideo";
import {
  ASPECT_DIMENSIONS,
  type AspectRatio,
  type EffectsConfig,
  type HookConfig,
  type SubtitleConfig,
} from "../remotion/lib/types";

export interface BrowserRenderParams {
  videoUrl: string;
  durationInSeconds: number;
  aspectRatio?: AspectRatio;
  subtitles?: SubtitleConfig | null;
  hook?: HookConfig | null;
  effects?: EffectsConfig | null;
  onProgress?: (progress: number) => void;
  signal?: AbortSignal;
}

/**
 * Port of OpenShorts lib/renderInBrowser.js using @remotion/web-renderer (WebCodecs).
 * Loaded dynamically on demand so initial page load stays fast and resilient.
 */
export async function renderInBrowser({
  videoUrl,
  durationInSeconds = 30,
  aspectRatio = "9:16",
  subtitles = null,
  hook = null,
  effects = null,
  onProgress,
  signal,
}: BrowserRenderParams): Promise<string> {
  const { renderMediaOnWeb } = await import("@remotion/web-renderer");
  const fps = 30;
  const durationInFrames = Math.max(1, Math.round(durationInSeconds * fps));
  const dims = ASPECT_DIMENSIONS[aspectRatio] ?? ASPECT_DIMENSIONS["9:16"];

  const inputProps = {
    videoUrl,
    durationInFrames,
    fps,
    width: dims.width,
    height: dims.height,
    subtitles,
    hook,
    effects,
  };

  const { getBlob } = await renderMediaOnWeb({
    composition: {
      component: ShortVideo,
      durationInFrames,
      fps,
      width: dims.width,
      height: dims.height,
      id: "ShortVideo",
      defaultProps: inputProps,
      calculateMetadata: () => ({
        durationInFrames,
        fps,
        width: dims.width,
        height: dims.height,
      }),
    },
    inputProps,
    container: "mp4",
    videoCodec: "h264",
    videoBitrate: "high",
    audioCodec: "aac",
    onProgress: onProgress ? ({ progress }) => onProgress(progress) : undefined,
    signal,
  });

  const blob = await getBlob();
  return URL.createObjectURL(blob);
}

export function downloadBlobUrl(blobUrl: string, filename = "clip.mp4"): void {
  const link = document.createElement("a");
  link.href = blobUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}
