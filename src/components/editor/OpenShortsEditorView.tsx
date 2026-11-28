import React, { useCallback, useDeferredValue, useEffect, useMemo, useReducer, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Columns2,
  Crop,
  Download,
  Film,
  Loader2,
  Plus,
  Redo2,
  Scissors,
  Sliders,
  Sparkles,
  Split,
  Subtitles as SubtitlesIcon,
  Trash2,
  Type as TypeIcon,
  Undo2,
} from "lucide-react";
import type { EffectsConfig, HookConfig, SubtitleConfig } from "../../remotion/lib/types";
import {
  PREVIEW_PX_PER_UNIT,
  luminance,
  type ClipItem,
  type ClipSubtitleState,
  type FramingMode,
  type ProjectJob,
  type SegmentRange,
  type TranscriptWord,
} from "../../types/studio";
import { ErrorBoundary } from "../ErrorBoundary";
import RemotionPreview from "../RemotionPreview";
import EffectsExportPanel from "./EffectsExportPanel";
import HookPanel from "./HookPanel";
import ReframePanel from "./ReframePanel";
import SubtitlesPanel from "./SubtitlesPanel";

interface OpenShortsEditorViewProps {
  jobs: ProjectJob[];
  selectedJobId: string | null;
  selectedClipIndex: number | null;
  onSelectClip: (jobId: string, clipIndex: number) => void;
  onJobUpdated: (job: ProjectJob) => void;
  onGoToCreate: () => void;
  onGoToMyClips: () => void;
}

type InspectorTab = "recut" | "reframe" | "subtitles" | "hook" | "export";

const MIN_SEGMENT_SECONDS = 0.5;
const SNAP_WINDOW_SECONDS = 0.35;
const CHUNK_WORDS = 50;
const COVERAGE_EPSILON = 0.02;

const SEGMENT_COLORS = [
  "#E5A93C",
  "#38BDF8",
  "#34D399",
  "#C084FC",
  "#FBBF24",
  "#60A5FA",
];

function fmt(t: number): string {
  if (!Number.isFinite(t)) return "–:––";
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, "0")}`;
}

function totalOf(segments: SegmentRange[]): number {
  return segments.reduce((acc, s) => acc + (s.end - s.start), 0);
}

interface EditorState {
  segments: SegmentRange[];
  selected: number;
  past: SegmentRange[][];
  future: SegmentRange[][];
  pendingBase: SegmentRange[] | null;
}

type EditorAction =
  | { type: "init"; segments: SegmentRange[] }
  | { type: "select"; index: number }
  | { type: "preview"; segments: SegmentRange[] }
  | { type: "commit"; segments: SegmentRange[]; select?: number }
  | { type: "undo" }
  | { type: "redo" };

function editorReducer(state: EditorState, action: EditorAction): EditorState {
  switch (action.type) {
    case "init":
      return { segments: action.segments, selected: 0, past: [], future: [], pendingBase: null };
    case "select":
      return { ...state, selected: action.index };
    case "preview":
      return { ...state, segments: action.segments, pendingBase: state.pendingBase || state.segments };
    case "commit": {
      const base = state.pendingBase || state.segments;
      return {
        ...state,
        segments: action.segments,
        selected: Math.max(0, Math.min(action.select ?? state.selected, action.segments.length - 1)),
        past: [...state.past, base],
        future: [],
        pendingBase: null,
      };
    }
    case "undo": {
      if (!state.past.length) return state;
      const prev = state.past[state.past.length - 1];
      return {
        ...state,
        segments: prev,
        selected: Math.max(0, Math.min(state.selected, prev.length - 1)),
        past: state.past.slice(0, -1),
        future: [state.segments, ...state.future],
        pendingBase: null,
      };
    }
    case "redo": {
      if (!state.future.length) return state;
      const next = state.future[0];
      return {
        ...state,
        segments: next,
        selected: Math.max(0, Math.min(state.selected, next.length - 1)),
        past: [...state.past, state.segments],
        future: state.future.slice(1),
        pendingBase: null,
      };
    }
    default:
      return state;
  }
}

interface EdlResponse {
  segments: SegmentRange[];
  canonical: SegmentRange;
  framing: FramingMode;
  current_file: string;
  video_url: string;
  source: {
    available: boolean;
    url: string;
    duration: number;
    duration_estimated: boolean;
  };
  words: TranscriptWord[];
  limits: {
    max_total_seconds: number;
    max_segments: number;
  };
}

export default function OpenShortsEditorView({
  jobs,
  selectedJobId,
  selectedClipIndex,
  onSelectClip,
  onJobUpdated,
  onGoToCreate,
}: OpenShortsEditorViewProps) {
  const allClips = useMemo(() => {
    const out: Array<{ job: ProjectJob; clip: ClipItem }> = [];
    for (const j of jobs) {
      for (const c of j.clips) {
        out.push({ job: j, clip: c });
      }
    }
    return out;
  }, [jobs]);

  const activeEntry = useMemo(() => {
    if (selectedJobId !== null && selectedClipIndex !== null) {
      const match = allClips.find(
        (e) => e.job.id === selectedJobId && e.clip.index === selectedClipIndex
      );
      if (match) return match;
    }
    return allClips[0] || null;
  }, [allClips, selectedJobId, selectedClipIndex]);

  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("recut");
  const [monitorMode, setMonitorMode] = useState<"remotion" | "dual">("remotion");

  const [edl, setEdl] = useState<EdlResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [state, dispatch] = useReducer(editorReducer, {
    segments: [],
    selected: 0,
    past: [],
    future: [],
    pendingBase: null,
  });
  const { segments, selected } = state;

  const [snapToWords, setSnapToWords] = useState(true);
  const [reapplyCaptions, setReapplyCaptions] = useState(true);
  const [framing, setFraming] = useState<FramingMode>("auto");
  const [renderedFraming, setRenderedFraming] = useState<FramingMode>("auto");
  const [renderedSegments, setRenderedSegments] = useState<SegmentRange[] | null>(null);
  const [rendering, setRendering] = useState(false);
  const [renderError, setRenderError] = useState<string | null>(null);

  const [selectedWord, setSelectedWord] = useState<TranscriptWord | null>(null);
  const [playhead, setPlayhead] = useState(0);
  const [sourceTime, setSourceTime] = useState(0);
  const [markIn, setMarkIn] = useState<number | null>(null);
  const [markOut, setMarkOut] = useState<number | null>(null);
  const [ghost, setGhost] = useState<SegmentRange | null>(null);

  // Live Remotion draft state for Subtitles, Hook, and Effects
  const [draftSubtitles, setDraftSubtitles] = useState<ClipSubtitleState | null>(null);
  const [draftHook, setDraftHook] = useState<HookConfig>({
    text: "",
    position: "top",
    size: "M",
    style: "pill",
    font: "montserrat",
    entranceAnimation: "spring",
    displayDurationSec: 5,
  });
  const [draftEffects, setDraftEffects] = useState<EffectsConfig>({
    segments: [
      {
        startSec: 0,
        endSec: 30,
        zoom: 1,
        zoomCenterX: 0.5,
        zoomCenterY: 0.5,
        brightness: 1,
        contrast: 1,
        saturate: 1,
      },
    ],
  });

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const sourceRef = useRef<HTMLVideoElement | null>(null);
  const clipTrackRef = useRef<HTMLDivElement | null>(null);
  const sourceTrackRef = useRef<HTMLDivElement | null>(null);
  const transcriptRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<any>(null);

  // Sync draft configs whenever active clip changes
  useEffect(() => {
    if (!activeEntry) return;
    const { job, clip } = activeEntry;
    setDraftSubtitles(clip.subtitles);
    setDraftHook(
      clip.hook || {
        text: clip.title,
        position: "top",
        size: "M",
        style: "pill",
        font: "montserrat",
        entranceAnimation: "spring",
        displayDurationSec: Math.min(5, Math.max(2, clip.duration)),
      }
    );
    setDraftEffects(
      clip.effects || {
        segments: [
          {
            startSec: 0,
            endSec: Math.max(1, clip.duration),
            zoom: 1,
            zoomCenterX: 0.5,
            zoomCenterY: 0.5,
            brightness: 1,
            contrast: 1,
            saturate: 1,
          },
        ],
      }
    );

    let cancelled = false;
    setLoadError(null);
    fetch(`/api/clip/${job.id}/${clip.index}/edl`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("No se pudo cargar el EDL"))))
      .then((data: EdlResponse) => {
        if (cancelled) return;
        setEdl(data);
        dispatch({ type: "init", segments: data.segments.map((s) => ({ ...s })) });
        setRenderedSegments(data.segments.map((s) => ({ ...s })));
        setFraming(data.framing || "auto");
        setRenderedFraming(data.framing || "auto");
        setMarkIn(null);
        setMarkOut(null);
        setPlayhead(0);
      })
      .catch((e) => {
        if (!cancelled) setLoadError(e instanceof Error ? e.message : "Error cargando EDL");
      });
    return () => {
      cancelled = true;
    };
  }, [activeEntry?.job.id, activeEntry?.clip.index]);

  const seekRef = useRef<{ pending: number | null; raf: number; timer: any }>({
    pending: null,
    raf: 0,
    timer: 0,
  });

  const applySeek = useCallback(() => {
    if (seekRef.current.raf) cancelAnimationFrame(seekRef.current.raf);
    if (seekRef.current.timer) clearTimeout(seekRef.current.timer);
    seekRef.current.raf = 0;
    seekRef.current.timer = 0;
    const v = sourceRef.current;
    const t = seekRef.current.pending;
    if (!v || t === null || v.readyState === 0) return;
    if (!v.paused) v.pause();
    try {
      v.currentTime = Math.max(0, t);
    } catch {
      // Ignore refused seek
    }
    seekRef.current.pending = null;
  }, []);

  const seekSource = useCallback(
    (t: number) => {
      if (!Number.isFinite(t)) return;
      setSourceTime(t);
      seekRef.current.pending = t;
      if (seekRef.current.raf || seekRef.current.timer) return;
      seekRef.current.raf = requestAnimationFrame(applySeek);
      seekRef.current.timer = setTimeout(applySeek, 120);
    },
    [applySeek]
  );

  useEffect(() => {
    return () => {
      if (seekRef.current.raf) cancelAnimationFrame(seekRef.current.raf);
      if (seekRef.current.timer) clearTimeout(seekRef.current.timer);
    };
  }, []);

  const words = edl?.words || [];
  const sourceDuration = edl?.source?.duration || activeEntry?.job.sourceDuration || 0;
  const sourceAvailable = Boolean(edl?.source?.available);
  const canonical = edl?.canonical || { start: 0, end: sourceDuration };
  const limits = edl?.limits || { max_total_seconds: 180, max_segments: 12 };
  const bounds = sourceAvailable
    ? { lo: 0, hi: sourceDuration }
    : { lo: canonical.start, hi: canonical.end };
  const minSeg = Math.min(MIN_SEGMENT_SECONDS, Math.max(0.1, bounds.hi - bounds.lo));

  const snapEdge = useCallback(
    (t: number, edge: "start" | "end") => {
      if (!snapToWords || !words.length) return t;
      let best = t;
      let bestDist = SNAP_WINDOW_SECONDS;
      for (const w of words) {
        const candidate = edge === "start" ? w.s : w.e;
        const d = Math.abs(candidate - t);
        if (d < bestDist) {
          bestDist = d;
          best = candidate;
        }
      }
      return best;
    },
    [snapToWords, words]
  );

  // OpenShorts Segment Dragging
  const onDragMove = useCallback((e: PointerEvent) => {
    const d = dragRef.current;
    if (!d || d.kind === "ghost") return;
    const dt = (e.clientX - d.startX) / d.pxPerSec;
    const orig = d.base[d.idx];
    const seg = { ...orig };
    if (d.edge === "move") {
      const len = orig.end - orig.start;
      seg.start = Math.max(d.lo, Math.min(orig.start + dt, d.hi - len));
      seg.end = seg.start + len;
    } else if (d.edge === "start") {
      seg.start = Math.max(d.lo, Math.min(orig.start + dt, orig.end - d.minSeg));
    } else {
      seg.end = Math.min(d.hi, Math.max(orig.end + dt, orig.start + d.minSeg));
    }
    if (d.scrub) d.seek(d.edge === "end" ? seg.end : seg.start);
    const next = d.base.map((s: SegmentRange, i: number) => (i === d.idx ? seg : s));
    d.last = { seg, next };
    dispatch({ type: "preview", segments: next });
  }, []);

  const onDragUp = useCallback(() => {
    const d = dragRef.current;
    dragRef.current = null;
    window.removeEventListener("pointermove", onDragMove);
    window.removeEventListener("pointerup", onDragUp);
    window.removeEventListener("pointercancel", onDragUp);
    if (!d || !d.last) return;
    const { seg, next } = d.last as { seg: SegmentRange; next: SegmentRange[] };
    const snapped = { ...seg };
    if (d.edge === "move") {
      const len = seg.end - seg.start;
      const start = Math.max(d.lo, Math.min(d.snap(seg.start, "start"), d.hi - len));
      snapped.start = start;
      snapped.end = start + len;
    } else if (d.edge === "start") {
      snapped.start = Math.max(d.lo, Math.min(d.snap(seg.start, "start"), seg.end - d.minSeg));
    } else {
      snapped.end = Math.min(d.hi, Math.max(d.snap(seg.end, "end"), seg.start + d.minSeg));
    }
    const clean = {
      start: Math.round(snapped.start * 1000) / 1000,
      end: Math.round(snapped.end * 1000) / 1000,
    };
    dispatch({
      type: "commit",
      segments: next.map((s, i) => (i === d.idx ? clean : s)),
      select: d.idx,
    });
  }, [onDragMove]);

  const startTrimDrag = (
    e: React.PointerEvent,
    idx: number,
    edge: "move" | "start" | "end",
    trackEl: HTMLDivElement | null,
    secondsOnTrack: number
  ) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const rect = trackEl?.getBoundingClientRect();
    if (!rect || !secondsOnTrack) return;
    const scrub = trackEl === sourceTrackRef.current;
    if (scrub && segments[idx]) {
      seekSource(edge === "end" ? segments[idx].end : segments[idx].start);
    }
    dragRef.current = {
      idx,
      edge,
      startX: e.clientX,
      pxPerSec: rect.width / secondsOnTrack,
      base: segments.map((s) => ({ ...s })),
      last: null,
      lo: bounds.lo,
      hi: bounds.hi,
      minSeg,
      snap: snapEdge,
      scrub,
      seek: seekSource,
    };
    dispatch({ type: "select", index: idx });
    window.addEventListener("pointermove", onDragMove);
    window.addEventListener("pointerup", onDragUp);
    window.addEventListener("pointercancel", onDragUp);
  };

  // Ghost Drag on Source Track (mark IN/OUT)
  const onGhostMove = useCallback((e: PointerEvent) => {
    const d = dragRef.current;
    if (!d || d.kind !== "ghost") return;
    const t = Math.max(0, Math.min(d.duration, d.t0 + (e.clientX - d.startX) / d.pxPerSec));
    d.seek(t);
    d.range = { start: Math.min(d.t0, t), end: Math.max(d.t0, t) };
    setGhost({ ...d.range });
  }, []);

  const onGhostUp = useCallback(() => {
    const d = dragRef.current;
    dragRef.current = null;
    window.removeEventListener("pointermove", onGhostMove);
    window.removeEventListener("pointerup", onGhostUp);
    window.removeEventListener("pointercancel", onGhostUp);
    setGhost(null);
    if (!d || !d.range) return;
    const seg = {
      start: Math.round(d.snap(d.range.start, "start") * 1000) / 1000,
      end: Math.round(d.snap(d.range.end, "end") * 1000) / 1000,
    };
    if (seg.end - seg.start < d.minSeg) return;
    d.mark(seg.start, seg.end);
  }, [onGhostMove]);

  const startGhostDrag = (e: React.PointerEvent) => {
    if (e.button !== 0 || !sourceAvailable || !sourceDuration) return;
    const rect = sourceTrackRef.current?.getBoundingClientRect();
    if (!rect) return;
    e.preventDefault();
    const t0 = ((e.clientX - rect.left) / rect.width) * sourceDuration;
    seekSource(t0);
    dragRef.current = {
      kind: "ghost",
      startX: e.clientX,
      pxPerSec: rect.width / sourceDuration,
      t0,
      duration: sourceDuration,
      range: null,
      snap: snapEdge,
      minSeg,
      seek: seekSource,
      mark: (a: number, b: number) => {
        setMarkIn(a);
        setMarkOut(b);
      },
    };
    window.addEventListener("pointermove", onGhostMove);
    window.addEventListener("pointerup", onGhostUp);
    window.addEventListener("pointercancel", onGhostUp);
  };

  // Three-point editing helpers
  const markRange = useMemo(() => {
    if (markIn === null || markOut === null) return null;
    const lo = Math.min(markIn, markOut);
    const hi = Math.max(markIn, markOut);
    return hi - lo >= minSeg ? { start: lo, end: hi } : null;
  }, [markIn, markOut, minSeg]);

  const insertMarked = useCallback(() => {
    if (!markRange || segments.length >= limits.max_segments) return;
    const pos = Math.min(selected + 1, segments.length);
    const next = [...segments];
    next.splice(pos, 0, { ...markRange });
    dispatch({ type: "commit", segments: next, select: pos });
    setMarkIn(null);
    setMarkOut(null);
  }, [markRange, segments, selected, limits.max_segments]);

  const replaceWithMarked = useCallback(() => {
    if (!markRange || !segments[selected]) return;
    const next = segments.map((s, i) => (i === selected ? { ...markRange } : s));
    dispatch({ type: "commit", segments: next, select: selected });
    setMarkIn(null);
    setMarkOut(null);
  }, [markRange, segments, selected]);

  const splitAtPlayhead = useCallback(() => {
    if (segments.length >= limits.max_segments) return;
    let acc = 0;
    for (let i = 0; i < segments.length; i++) {
      const s = segments[i];
      const len = s.end - s.start;
      if (playhead > acc + minSeg && playhead < acc + len - minSeg) {
        const cutAt = Math.round((s.start + (playhead - acc)) * 1000) / 1000;
        const next = [...segments];
        next.splice(i, 1, { start: s.start, end: cutAt }, { start: cutAt, end: s.end });
        dispatch({ type: "commit", segments: next, select: i + 1 });
        return;
      }
      acc += len;
    }
  }, [segments, playhead, minSeg, limits.max_segments]);

  const deleteSelectedSegment = useCallback(() => {
    if (segments.length <= 1) return;
    const next = segments.filter((_, i) => i !== selected);
    dispatch({ type: "commit", segments: next, select: Math.max(0, selected - 1) });
  }, [segments, selected]);

  const moveSegment = (dir: -1 | 1) => {
    const target = selected + dir;
    if (target < 0 || target >= segments.length) return;
    const next = [...segments];
    const [item] = next.splice(selected, 1);
    next.splice(target, 0, item);
    dispatch({ type: "commit", segments: next, select: target });
  };

  // Coverage calculation (OpenShorts rendered vs unrendered spans)
  const coverage = useMemo(() => {
    if (!segments.length) return [];
    if (!renderedSegments || framing !== renderedFraming) {
      return [{ start: 0, end: totalOf(segments), rendered: null as number | null }];
    }
    const spans: Array<{ start: number; end: number; rendered: number | null }> = [];
    let clipAcc = 0;
    for (const seg of segments) {
      const pieces: Array<{ lo: number; hi: number; rendered: number }> = [];
      let renAcc = 0;
      for (const r of renderedSegments) {
        const lo = Math.max(seg.start, r.start);
        const hi = Math.min(seg.end, r.end);
        if (hi - lo > COVERAGE_EPSILON) {
          pieces.push({ lo, hi, rendered: renAcc + (lo - r.start) });
        }
        renAcc += r.end - r.start;
      }
      pieces.sort((a, b) => a.lo - b.lo);
      let cursor = seg.start;
      for (const piece of pieces) {
        const lo = Math.max(piece.lo, cursor);
        if (piece.hi - lo <= COVERAGE_EPSILON) continue;
        if (lo - cursor > COVERAGE_EPSILON) {
          spans.push({ start: clipAcc + (cursor - seg.start), end: clipAcc + (lo - seg.start), rendered: null });
        }
        spans.push({
          start: clipAcc + (lo - seg.start),
          end: clipAcc + (piece.hi - seg.start),
          rendered: piece.rendered + (lo - piece.lo),
        });
        cursor = piece.hi;
      }
      if (seg.end - cursor > COVERAGE_EPSILON) {
        spans.push({ start: clipAcc + (cursor - seg.start), end: clipAcc + (seg.end - seg.start), rendered: null });
      }
      clipAcc += seg.end - seg.start;
    }
    return spans;
  }, [segments, renderedSegments, framing, renderedFraming]);

  const dirty = useMemo(() => {
    if (!renderedSegments || framing !== renderedFraming) return true;
    if (segments.length !== renderedSegments.length) return true;
    return segments.some(
      (s, i) =>
        Math.abs(s.start - renderedSegments[i].start) > 0.01 ||
        Math.abs(s.end - renderedSegments[i].end) > 0.01
    );
  }, [segments, renderedSegments, framing, renderedFraming]);

  const total = totalOf(segments);
  const overCaps = total > limits.max_total_seconds || segments.length > limits.max_segments;

  const doRerender = async () => {
    if (!activeEntry || overCaps) return;
    setRendering(true);
    setRenderError(null);
    try {
      const res = await fetch("/api/clip/rerender", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          job_id: activeEntry.job.id,
          clip_index: activeEntry.clip.index,
          segments,
          framing,
          reapply_captions: reapplyCaptions,
        }),
      });
      const data = (await res.json()) as { clip?: ClipItem; error?: string };
      if (!res.ok || !data.clip) throw new Error(data.error || "Error re-renderizando corte");
      setRenderedSegments(data.clip.segments.map((s) => ({ ...s })));
      setRenderedFraming(data.clip.framing);
      setDraftSubtitles(data.clip.subtitles);
      const jobRes = await fetch(`/api/jobs/${activeEntry.job.id}`);
      if (jobRes.ok) {
        const jData = (await jobRes.json()) as { job: ProjectJob };
        onJobUpdated(jData.job);
      }
    } catch (err) {
      setRenderError(err instanceof Error ? err.message : "Error re-renderizando");
    } finally {
      setRendering(false);
    }
  };

  const refreshParentJob = useCallback(async () => {
    if (!activeEntry) return;
    const res = await fetch(`/api/jobs/${activeEntry.job.id}`);
    if (res.ok) {
      const data = (await res.json()) as { job: ProjectJob };
      onJobUpdated(data.job);
    }
  }, [activeEntry?.job.id, onJobUpdated]);

  // Keyboard Shortcuts (OpenShorts ClipEditor)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        dispatch({ type: e.shiftKey ? "redo" : "undo" });
        return;
      }
      if (e.key.toLowerCase() === "s") {
        e.preventDefault();
        splitAtPlayhead();
      } else if (e.key.toLowerCase() === "i") {
        e.preventDefault();
        setMarkIn(Math.round(sourceTime * 1000) / 1000);
      } else if (e.key.toLowerCase() === "o") {
        e.preventDefault();
        setMarkOut(Math.round(sourceTime * 1000) / 1000);
      } else if (e.key === ",") {
        e.preventDefault();
        insertMarked();
      } else if (e.key === ".") {
        e.preventDefault();
        replaceWithMarked();
      } else if (e.key === "Backspace" || e.key === "Delete") {
        e.preventDefault();
        deleteSelectedSegment();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [splitAtPlayhead, sourceTime, insertMarked, replaceWithMarked, deleteSelectedSegment]);

  // Transcript scroll & chunks
  const selectedSeg = segments[selected];
  const highlightSeg = useDeferredValue(selectedSeg);
  const anchorIndex = useMemo(
    () => (selectedSeg ? words.findIndex((w) => w.e > selectedSeg.start) : -1),
    [words, selectedSeg]
  );
  const activeWordIndex = useMemo(() => {
    let lo = 0;
    let hi = words.length - 1;
    let best = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (words[mid].s <= sourceTime) {
        best = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return best;
  }, [words, sourceTime]);

  const chunks = useMemo(() => {
    const out: Array<{ offset: number; items: TranscriptWord[] }> = [];
    for (let i = 0; i < words.length; i += CHUNK_WORDS) {
      out.push({ offset: i, items: words.slice(i, i + CHUNK_WORDS) });
    }
    return out;
  }, [words]);

  const pickWord = useCallback(
    (w: TranscriptWord) => {
      setSelectedWord((prev) => (prev && prev.s === w.s && prev.e === w.e ? null : w));
      seekSource(w.s);
    },
    [seekSource]
  );

  // Build live Remotion SubtitleConfig from draftSubtitles
  const liveSubtitleConfig: SubtitleConfig | null = useMemo(() => {
    if (!draftSubtitles || !draftSubtitles.enabled || !draftSubtitles.captions.length) return null;
    return {
      captions: draftSubtitles.captions,
      position: draftSubtitles.position,
      maxChars: draftSubtitles.maxChars,
      maxDurationMs: draftSubtitles.maxDuration * 1000,
      style: {
        fontFamily: draftSubtitles.fontName,
        fontSize: Math.round(draftSubtitles.fontSize * 0.85 * PREVIEW_PX_PER_UNIT),
        fontColor: draftSubtitles.fontColor,
        highlightColor: draftSubtitles.highlightColor,
        borderColor: draftSubtitles.borderColor,
        borderWidth: draftSubtitles.borderWidth * 1.5,
        bgColor: draftSubtitles.bgColor,
        bgOpacity: draftSubtitles.bgOpacity,
        animation: draftSubtitles.animation,
        baseOpacity: draftSubtitles.style === "karaoke" ? draftSubtitles.baseOpacity : 1,
        uppercase: draftSubtitles.style === "karaoke" ? draftSubtitles.uppercase : false,
        reveal: draftSubtitles.style === "karaoke" && draftSubtitles.reveal,
        shadow: draftSubtitles.style === "karaoke" ? draftSubtitles.shadow : 0,
        highlightTextColor:
          luminance(draftSubtitles.highlightColor) > 0.6
            ? "#000000"
            : draftSubtitles.fontColor,
      },
    };
  }, [draftSubtitles]);

  const liveHookConfig: HookConfig | null = useMemo(() => {
    if (!activeEntry) return null;
    if (!activeEntry.clip.hook && inspectorTab !== "hook") return null;
    if (!draftHook.text.trim()) return null;
    return draftHook;
  }, [activeEntry, inspectorTab, draftHook]);

  if (!activeEntry) {
    return (
      <div className="max-w-3xl mx-auto px-4 sm:px-6 py-20 text-center">
        <div className="mx-auto w-12 h-12 rounded-xl border border-zinc-800 bg-[#111114] flex items-center justify-center mb-5">
          <Scissors size={22} className="text-zinc-400" />
        </div>
        <h2 className="text-xl font-semibold text-zinc-100">Selecciona o crea un clip para editar</h2>
        <p className="mt-2 text-sm text-zinc-400 max-w-md mx-auto">
          El editor de OpenShorts te permite recortar fragmentos por línea de tiempo, ajustar el seguimiento facial, personalizar y traducir subtítulos, añadir hooks y exportar en MP4.
        </p>
        <button
          type="button"
          onClick={onGoToCreate}
          className="mt-6 inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#E5A93C] hover:bg-[#EEB955] text-[#09090B] text-sm font-semibold transition-colors"
        >
          <Plus size={16} />
          Crear nuevo clip
        </button>
      </div>
    );
  }

  const { job, clip } = activeEntry;
  const clipTrackSeconds = Math.max(total, totalOf(renderedSegments || []), 0.001);
  let runningOffset = 0;
  const blocks = segments.map((s, i) => {
    const left = (runningOffset / clipTrackSeconds) * 100;
    const width = ((s.end - s.start) / clipTrackSeconds) * 100;
    runningOffset += s.end - s.start;
    return { seg: s, i, left, width };
  });

  return (
    <div className="max-w-[1600px] mx-auto px-4 sm:px-6 py-5 space-y-4">
      {/* Editor Top Workspace Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-zinc-800/80">
        <div className="flex items-center gap-3 min-w-0">
          <select
            value={`${job.id}::${clip.index}`}
            onChange={(e) => {
              const [jid, cidx] = e.target.value.split("::");
              onSelectClip(jid, Number(cidx));
            }}
            className="rounded-lg border border-zinc-800 bg-[#111114] px-3 py-1.5 text-sm font-medium text-zinc-100 max-w-[320px] truncate focus:outline-none focus:border-[#E5A93C]"
          >
            {allClips.map(({ job: j, clip: c }) => (
              <option key={`${j.id}::${c.index}`} value={`${j.id}::${c.index}`}>
                {j.name} — {c.title}
              </option>
            ))}
          </select>
          <span className="text-xs text-zinc-400 font-mono-tabular hidden sm:inline">
            {total.toFixed(1)}s · {clip.aspectRatio} · {segments.length} seg
          </span>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1 p-0.5 rounded-lg bg-[#111114] border border-zinc-800">
            <button
              type="button"
              onClick={() => setMonitorMode("remotion")}
              className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
                monitorMode === "remotion" ? "bg-zinc-800 text-zinc-100" : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              Vista Remotion
            </button>
            <button
              type="button"
              onClick={() => setMonitorMode("dual")}
              className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
                monitorMode === "dual" ? "bg-zinc-800 text-zinc-100" : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              Monitor Doble
            </button>
          </div>

          <button
            type="button"
            onClick={() => dispatch({ type: "undo" })}
            disabled={!state.past.length}
            className="p-2 rounded-lg border border-zinc-800 bg-[#111114] text-zinc-300 hover:text-white disabled:opacity-35"
            title="Deshacer (Cmd/Ctrl+Z)"
          >
            <Undo2 size={14} />
          </button>
          <button
            type="button"
            onClick={() => dispatch({ type: "redo" })}
            disabled={!state.future.length}
            className="p-2 rounded-lg border border-zinc-800 bg-[#111114] text-zinc-300 hover:text-white disabled:opacity-35"
            title="Rehacer"
          >
            <Redo2 size={14} />
          </button>

          <a
            href={`/api/clip/${job.id}/${clip.index}/download`}
            download
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#E5A93C] hover:bg-[#EEB955] text-[#09090B] text-xs font-semibold transition-colors whitespace-nowrap"
          >
            <Download size={13} />
            Exportar MP4
          </a>
        </div>
      </div>

      {loadError && (
        <div className="flex items-center gap-2 rounded-lg border border-red-900/60 bg-red-950/30 px-4 py-2.5 text-xs text-red-300">
          <AlertCircle size={15} />
          <span>{loadError}</span>
        </div>
      )}

      {/* Main Editor Grid: Left Stage + Timeline, Right OpenShorts Inspector */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* Left/Center: Monitors + OpenShorts Dual Timeline */}
        <div className="xl:col-span-8 space-y-4">
          {/* Preview Stage */}
          <div className="rounded-xl border border-zinc-800 bg-[#111114] p-4">
            {monitorMode === "remotion" ? (
              <div className="flex justify-center bg-black rounded-lg border border-zinc-800/80 overflow-hidden h-[460px]">
                <div
                  className="h-full"
                  style={{
                    aspectRatio: clip.aspectRatio.replace(":", "/"),
                    maxWidth: "100%",
                  }}
                >
                  <ErrorBoundary
                    fallbackTitle="Error en vista previa Remotion"
                    onReset={() => setMonitorMode("dual")}
                  >
                    <RemotionPreview
                      videoUrl={clip.rawVideoUrl}
                      durationInSeconds={Math.max(1, clip.duration)}
                      aspectRatio={clip.aspectRatio}
                      subtitles={liveSubtitleConfig}
                      hook={liveHookConfig}
                      effects={draftEffects}
                    />
                  </ErrorBoundary>
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs text-zinc-400">
                    <span>Monitor de Origen</span>
                    <span className="font-mono-tabular">{fmt(sourceTime)} / {fmt(sourceDuration)}</span>
                  </div>
                  <div className="bg-black rounded-lg border border-zinc-800 overflow-hidden aspect-video">
                    <video
                      ref={sourceRef}
                      src={job.sourceStreamUrl}
                      controls
                      playsInline
                      onTimeUpdate={(e) => setSourceTime(e.currentTarget.currentTime)}
                      className="w-full h-full object-contain"
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs text-zinc-400">
                    <span>Clip Resultante</span>
                    <span className="font-mono-tabular">{fmt(playhead)} / {fmt(total)}</span>
                  </div>
                  <div className="bg-black rounded-lg border border-zinc-800 overflow-hidden aspect-video flex justify-center">
                    <video
                      ref={videoRef}
                      src={clip.videoUrl}
                      controls
                      playsInline
                      onTimeUpdate={(e) => setPlayhead(e.currentTarget.currentTime)}
                      className="h-full object-contain"
                    />
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* OpenShorts ClipEditor Dual Timeline */}
          <div className="rounded-xl border border-zinc-800 bg-[#111114] p-4 space-y-4 select-none">
            {/* Source Track */}
            <div>
              <div className="flex items-center justify-between mb-1.5 gap-3 text-[11px]">
                <span className="font-mono-tabular text-zinc-400">
                  ORIGEN · {fmt(sourceDuration)}
                  {markRange ? ` · MARCA ${fmt(markRange.start)}–${fmt(markRange.end)}` : ""}
                </span>
                <span className="text-zinc-500 hidden md:inline">
                  Arrastra en vacío para marcar IN/OUT · Arrastra bloque o bordes para recortar
                </span>
              </div>

              <div
                ref={sourceTrackRef}
                onPointerDown={startGhostDrag}
                className="relative h-9 rounded-lg border border-zinc-800 bg-[#09090B] overflow-hidden cursor-crosshair touch-none"
              >
                {sourceDuration > 0 && (
                  <div
                    className="absolute top-0 bottom-0 border-x border-zinc-700/60 bg-zinc-800/25 pointer-events-none"
                    style={{
                      left: `${(canonical.start / sourceDuration) * 100}%`,
                      width: `${((canonical.end - canonical.start) / sourceDuration) * 100}%`,
                    }}
                  />
                )}

                {sourceDuration > 0 &&
                  segments.map((seg, i) => (
                    <div
                      key={i}
                      onPointerDown={(e) =>
                        startTrimDrag(e, i, "move", sourceTrackRef.current, sourceDuration)
                      }
                      className={`absolute top-1 bottom-1 rounded cursor-grab active:cursor-grabbing ${
                        i === selected ? "ring-1 ring-white" : ""
                      }`}
                      style={{
                        left: `${(seg.start / sourceDuration) * 100}%`,
                        width: `${Math.max(((seg.end - seg.start) / sourceDuration) * 100, 0.8)}%`,
                        minWidth: "14px",
                        backgroundColor: SEGMENT_COLORS[i % SEGMENT_COLORS.length],
                      }}
                    >
                      <div
                        onPointerDown={(e) =>
                          startTrimDrag(e, i, "start", sourceTrackRef.current, sourceDuration)
                        }
                        className="absolute left-0 top-0 bottom-0 w-2 cursor-ew-resize bg-black/30 rounded-l"
                      />
                      <div
                        onPointerDown={(e) =>
                          startTrimDrag(e, i, "end", sourceTrackRef.current, sourceDuration)
                        }
                        className="absolute right-0 top-0 bottom-0 w-2 cursor-ew-resize bg-black/30 rounded-r"
                      />
                    </div>
                  ))}

                {markRange && sourceDuration > 0 && !ghost && (
                  <div
                    className="absolute top-0 bottom-0 border-2 border-dashed border-[#E5A93C] bg-[#E5A93C]/20 pointer-events-none"
                    style={{
                      left: `${(markRange.start / sourceDuration) * 100}%`,
                      width: `${((markRange.end - markRange.start) / sourceDuration) * 100}%`,
                    }}
                  />
                )}

                {ghost && sourceDuration > 0 && (
                  <div
                    className="absolute top-0 bottom-0 bg-[#E5A93C]/30 border border-[#E5A93C] pointer-events-none"
                    style={{
                      left: `${(ghost.start / sourceDuration) * 100}%`,
                      width: `${((ghost.end - ghost.start) / sourceDuration) * 100}%`,
                    }}
                  />
                )}
              </div>
            </div>

            {/* Clip Track + Coverage Bar */}
            <div>
              <div className="flex items-center justify-between mb-1.5 text-[11px]">
                <span className="font-mono-tabular text-zinc-400">
                  LÍNEA DEL CLIP · {fmt(total)} ({segments.length} {segments.length === 1 ? "segmento" : "segmentos"})
                </span>
                <span className="font-mono-tabular text-zinc-500">
                  {dirty ? "Cambios pendientes de render" : "Renderizado al día"}
                </span>
              </div>

              <div
                ref={clipTrackRef}
                onClick={(e) => {
                  const rect = clipTrackRef.current?.getBoundingClientRect();
                  if (!rect) return;
                  const t = ((e.clientX - rect.left) / rect.width) * clipTrackSeconds;
                  setPlayhead(Math.max(0, Math.min(total, t)));
                  if (videoRef.current) videoRef.current.currentTime = Math.max(0, Math.min(total, t));
                }}
                className="relative h-10 rounded-lg border border-zinc-800 bg-[#09090B] overflow-hidden cursor-pointer touch-none"
              >
                {blocks.map(({ seg, i, left, width }) => (
                  <div
                    key={i}
                    onPointerDown={(e) =>
                      startTrimDrag(e, i, "move", clipTrackRef.current, clipTrackSeconds)
                    }
                    className={`absolute top-1.5 bottom-2.5 rounded flex items-center px-2 text-[10px] font-mono-tabular font-semibold text-[#09090B] truncate cursor-grab active:cursor-grabbing ${
                      i === selected ? "ring-1 ring-white" : ""
                    }`}
                    style={{
                      left: `${left}%`,
                      width: `${Math.max(width, 1.2)}%`,
                      backgroundColor: SEGMENT_COLORS[i % SEGMENT_COLORS.length],
                    }}
                  >
                    <div
                      onPointerDown={(e) =>
                        startTrimDrag(e, i, "start", clipTrackRef.current, clipTrackSeconds)
                      }
                      className="absolute left-0 top-0 bottom-0 w-2 cursor-ew-resize bg-black/25 rounded-l"
                    />
                    <span className="truncate mx-auto">#{i + 1} · {(seg.end - seg.start).toFixed(1)}s</span>
                    <div
                      onPointerDown={(e) =>
                        startTrimDrag(e, i, "end", clipTrackRef.current, clipTrackSeconds)
                      }
                      className="absolute right-0 top-0 bottom-0 w-2 cursor-ew-resize bg-black/25 rounded-r"
                    />
                  </div>
                ))}

                {/* Coverage bar along bottom edge */}
                <div className="absolute left-0 right-0 bottom-0 h-1 bg-zinc-900 pointer-events-none">
                  {coverage.map((sp, idx) => (
                    <div
                      key={idx}
                      className={sp.rendered === null ? "bg-red-500" : "bg-emerald-500"}
                      style={{
                        position: "absolute",
                        top: 0,
                        bottom: 0,
                        left: `${(sp.start / clipTrackSeconds) * 100}%`,
                        width: `${((sp.end - sp.start) / clipTrackSeconds) * 100}%`,
                      }}
                    />
                  ))}
                </div>

                {/* Playhead */}
                <div
                  className="absolute top-0 bottom-0 w-0.5 bg-white pointer-events-none"
                  style={{ left: `${Math.min(100, (playhead / clipTrackSeconds) * 100)}%` }}
                />
              </div>
            </div>

            {/* Timeline Controls Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setMarkIn(Math.round(sourceTime * 1000) / 1000)}
                  className="px-2.5 py-1 rounded-md border border-zinc-800 bg-[#09090B] hover:border-zinc-600 text-xs text-zinc-300"
                >
                  IN [I]
                </button>
                <button
                  type="button"
                  onClick={() => setMarkOut(Math.round(sourceTime * 1000) / 1000)}
                  className="px-2.5 py-1 rounded-md border border-zinc-800 bg-[#09090B] hover:border-zinc-600 text-xs text-zinc-300"
                >
                  OUT [O]
                </button>
                <button
                  type="button"
                  onClick={insertMarked}
                  disabled={!markRange}
                  className="px-2.5 py-1 rounded-md border border-zinc-800 bg-[#09090B] hover:border-zinc-600 disabled:opacity-35 text-xs text-zinc-300"
                >
                  Insertar [,]
                </button>
                <button
                  type="button"
                  onClick={replaceWithMarked}
                  disabled={!markRange}
                  className="px-2.5 py-1 rounded-md border border-zinc-800 bg-[#09090B] hover:border-zinc-600 disabled:opacity-35 text-xs text-zinc-300"
                >
                  Reemplazar [.]
                </button>
                <button
                  type="button"
                  onClick={splitAtPlayhead}
                  className="px-2.5 py-1 rounded-md border border-zinc-800 bg-[#09090B] hover:border-zinc-600 text-xs text-zinc-300 inline-flex items-center gap-1"
                >
                  <Split size={12} />
                  Dividir [S]
                </button>
                <button
                  type="button"
                  onClick={() => moveSegment(-1)}
                  disabled={selected <= 0}
                  className="p-1.5 rounded-md border border-zinc-800 bg-[#09090B] text-zinc-300 disabled:opacity-35"
                  title="Mover segmento a la izquierda"
                >
                  <ArrowLeft size={12} />
                </button>
                <button
                  type="button"
                  onClick={() => moveSegment(1)}
                  disabled={selected >= segments.length - 1}
                  className="p-1.5 rounded-md border border-zinc-800 bg-[#09090B] text-zinc-300 disabled:opacity-35"
                  title="Mover segmento a la derecha"
                >
                  <ArrowRight size={12} />
                </button>
                <button
                  type="button"
                  onClick={deleteSelectedSegment}
                  disabled={segments.length <= 1}
                  className="p-1.5 rounded-md border border-zinc-800 bg-[#09090B] text-zinc-300 hover:text-red-400 disabled:opacity-35"
                  title="Eliminar segmento"
                >
                  <Trash2 size={12} />
                </button>
              </div>

              <button
                type="button"
                onClick={doRerender}
                disabled={rendering || !dirty || overCaps}
                className="px-3.5 py-1.5 rounded-lg bg-[#E5A93C] hover:bg-[#EEB955] disabled:opacity-40 text-[#09090B] text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
              >
                {rendering && <Loader2 size={13} className="animate-spin" />}
                {rendering ? "Re-renderizando..." : "Aplicar recorte"}
              </button>
            </div>

            {renderError && <p className="text-xs text-red-400">{renderError}</p>}
          </div>
        </div>

        {/* Right: OpenShorts 5-Tab Tool Inspector */}
        <div className="xl:col-span-4 rounded-xl border border-zinc-800 bg-[#111114] overflow-hidden flex flex-col">
          {/* Inspector Tabs */}
          <div className="grid grid-cols-5 border-b border-zinc-800 bg-[#09090B]">
            {[
              { id: "recut", label: "Recorte", icon: Scissors },
              { id: "reframe", label: "Encuadre", icon: Crop },
              { id: "subtitles", label: "Subtítulos", icon: SubtitlesIcon },
              { id: "hook", label: "Hook", icon: TypeIcon },
              { id: "export", label: "Exportar", icon: Sliders },
            ].map((tab) => {
              const Icon = tab.icon;
              const active = inspectorTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setInspectorTab(tab.id as InspectorTab)}
                  className={`py-2.5 px-1 flex flex-col items-center gap-1 text-[11px] font-medium border-b-2 transition-colors ${
                    active
                      ? "border-[#E5A93C] text-[#E5A93C] bg-[#111114]"
                      : "border-transparent text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  <Icon size={14} />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          {/* Inspector Body */}
          <div className="p-4 max-h-[680px] overflow-y-auto custom-scrollbar">
            {inspectorTab === "recut" && (
              <div className="space-y-5">
                {/* Segments numerical inputs */}
                <div className="space-y-2">
                  <p className="text-xs font-medium text-zinc-400">
                    Segmentos ({segments.length})
                  </p>
                  {segments.map((seg, i) => (
                    <div
                      key={i}
                      onClick={() => dispatch({ type: "select", index: i })}
                      className={`flex items-center gap-2 p-2 rounded-lg border text-xs cursor-pointer ${
                        i === selected
                          ? "border-[#E5A93C] bg-[#E5A93C]/5"
                          : "border-zinc-800 bg-[#09090B]"
                      }`}
                    >
                      <span
                        className="w-2.5 h-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: SEGMENT_COLORS[i % SEGMENT_COLORS.length] }}
                      />
                      <span className="font-mono-tabular text-zinc-300">#{i + 1}</span>
                      <input
                        type="number"
                        step="0.1"
                        value={seg.start}
                        onChange={(e) => {
                          const val = Math.max(0, Math.min(seg.end - minSeg, Number(e.target.value) || 0));
                          dispatch({
                            type: "commit",
                            segments: segments.map((s, idx) => (idx === i ? { ...s, start: val } : s)),
                            select: i,
                          });
                        }}
                        className="w-20 rounded border border-zinc-800 bg-[#111114] px-2 py-1 font-mono-tabular text-zinc-100"
                      />
                      <span className="text-zinc-500">→</span>
                      <input
                        type="number"
                        step="0.1"
                        value={seg.end}
                        onChange={(e) => {
                          const val = Math.min(bounds.hi, Math.max(seg.start + minSeg, Number(e.target.value) || 0));
                          dispatch({
                            type: "commit",
                            segments: segments.map((s, idx) => (idx === i ? { ...s, end: val } : s)),
                            select: i,
                          });
                        }}
                        className="w-20 rounded border border-zinc-800 bg-[#111114] px-2 py-1 font-mono-tabular text-zinc-100"
                      />
                    </div>
                  ))}
                </div>

                {/* Framing Override */}
                <div>
                  <p className="text-xs font-medium text-zinc-400 mb-2">Encuadre al re-renderizar</p>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(["auto", "full", "track"] as FramingMode[]).map((f) => (
                      <button
                        key={f}
                        type="button"
                        onClick={() => setFraming(f)}
                        className={`py-1.5 rounded-md border text-xs transition-colors ${
                          framing === f
                            ? "border-[#E5A93C] bg-[#E5A93C]/10 text-[#E5A93C]"
                            : "border-zinc-800 bg-[#09090B] text-zinc-400"
                        }`}
                      >
                        {f === "auto" ? "Auto" : f === "full" ? "Completo" : "Seguimiento"}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Toggles */}
                <div className="space-y-2 text-xs text-zinc-300">
                  <label className="flex items-center justify-between cursor-pointer">
                    <span>Ajustar cortes a palabras</span>
                    <input
                      type="checkbox"
                      checked={snapToWords}
                      onChange={(e) => setSnapToWords(e.target.checked)}
                      className="accent-[#E5A93C]"
                    />
                  </label>
                  <label className="flex items-center justify-between cursor-pointer">
                    <span>Re-aplicar subtítulos tras recortar</span>
                    <input
                      type="checkbox"
                      checked={reapplyCaptions}
                      onChange={(e) => setReapplyCaptions(e.target.checked)}
                      className="accent-[#E5A93C]"
                    />
                  </label>
                </div>

                {/* Word-Level Interactive Transcript */}
                <div>
                  <p className="text-xs font-medium text-zinc-400 mb-2">
                    Transcripción interactiva (clic para situar origen)
                  </p>
                  <div
                    ref={transcriptRef}
                    className="h-56 overflow-y-auto custom-scrollbar rounded-lg border border-zinc-800 bg-[#09090B] p-3 flex flex-wrap gap-1 content-start"
                  >
                    {words.length === 0 ? (
                      <p className="text-xs text-zinc-500">Sin palabras transcritas para este video.</p>
                    ) : (
                      chunks.map((chunk) => {
                        const first = chunk.items[0];
                        const last = chunk.items[chunk.items.length - 1];
                        const lit = !highlightSeg
                          ? "none"
                          : last.e <= highlightSeg.start || first.s >= highlightSeg.end
                          ? "none"
                          : first.s >= highlightSeg.start && last.e <= highlightSeg.end
                          ? "all"
                          : highlightSeg;
                        const activeInChunk =
                          activeWordIndex >= chunk.offset &&
                          activeWordIndex < chunk.offset + chunk.items.length
                            ? activeWordIndex - chunk.offset
                            : -1;
                        return (
                          <TranscriptChunk
                            key={chunk.offset}
                            items={chunk.items}
                            offset={chunk.offset}
                            lit={lit}
                            active={activeInChunk}
                            selectedWord={selectedWord}
                            onPick={pickWord}
                          />
                        );
                      })
                    )}
                  </div>
                </div>
              </div>
            )}

            {inspectorTab === "reframe" && (
              <ReframePanel
                jobId={job.id}
                clip={clip}
                onClipUpdated={() => void refreshParentJob()}
              />
            )}

            {inspectorTab === "subtitles" && draftSubtitles && (
              <SubtitlesPanel
                jobId={job.id}
                clip={clip}
                totalClipsInProject={job.clips.length}
                draftSubtitles={draftSubtitles}
                onDraftChange={setDraftSubtitles}
                onClipUpdated={() => void refreshParentJob()}
                onAllClipsUpdated={() => void refreshParentJob()}
              />
            )}

            {inspectorTab === "hook" && (
              <HookPanel
                jobId={job.id}
                clip={clip}
                draftHook={draftHook}
                onDraftChange={setDraftHook}
                onClipUpdated={() => void refreshParentJob()}
              />
            )}

            {inspectorTab === "export" && (
              <EffectsExportPanel
                jobId={job.id}
                clip={clip}
                draftEffects={draftEffects}
                subtitleConfig={liveSubtitleConfig}
                hookConfig={liveHookConfig}
                onEffectsChange={setDraftEffects}
                onClipUpdated={() => void refreshParentJob()}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

const TranscriptChunk = React.memo(function TranscriptChunk({
  items,
  offset,
  lit,
  active,
  selectedWord,
  onPick,
}: {
  items: TranscriptWord[];
  offset: number;
  lit: "all" | "none" | SegmentRange;
  active: number;
  selectedWord: TranscriptWord | null;
  onPick: (w: TranscriptWord) => void;
}) {
  return (
    <>
      {items.map((w, i) => {
        const inside = lit === "all" || (lit !== "none" && w.e > lit.start && w.s < lit.end);
        const isActive = i === active;
        const isSel = selectedWord && selectedWord.s === w.s && selectedWord.e === w.e;
        return (
          <button
            key={`${w.s}-${offset + i}`}
            type="button"
            onClick={() => onPick(w)}
            title={`${fmt(w.s)} – ${fmt(w.e)}`}
            className={`px-1 py-0.5 rounded text-xs transition-colors ${
              isSel
                ? "bg-[#E5A93C] text-[#09090B] font-semibold"
                : isActive
                ? "bg-[#E5A93C]/30 text-zinc-100"
                : inside
                ? "text-zinc-200 hover:bg-zinc-800"
                : "text-zinc-500 hover:bg-zinc-800"
            }`}
          >
            {w.w}
          </button>
        );
      })}
    </>
  );
});
