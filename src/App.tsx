import React, { Suspense, lazy, useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import CreateClipsView from "./components/CreateClipsView";
import { ErrorBoundary } from "./components/ErrorBoundary";
import MyClipsView from "./components/MyClipsView";
import type { ProjectJob } from "./types/studio";

const OpenShortsEditorView = lazy(() => import("./components/editor/OpenShortsEditorView"));

type MainSection = "create" | "clips" | "editor";

export default function App() {
  const [section, setSection] = useState<MainSection>("create");
  const [jobs, setJobs] = useState<ProjectJob[]>([]);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [selectedProjectId, setSelectedProjectId] = useState<string | "all">("all");
  const [editorJobId, setEditorJobId] = useState<string | null>(null);
  const [editorClipIndex, setEditorClipIndex] = useState<number | null>(null);

  const fetchJobs = useCallback(async () => {
    try {
      const res = await fetch("/api/jobs");
      if (!res.ok) return;
      const data = (await res.json()) as { jobs: ProjectJob[] };
      setJobs(data.jobs || []);
    } catch {
      // Keep current state on transient network errors
    }
  }, []);

  useEffect(() => {
    void fetchJobs();
  }, [fetchJobs]);

  const upsertJob = useCallback((updated: ProjectJob) => {
    setJobs((prev) => {
      const exists = prev.some((j) => j.id === updated.id);
      if (!exists) return [updated, ...prev];
      return prev.map((j) => (j.id === updated.id ? updated : j));
    });
  }, []);

  const handleJobStarted = (job: ProjectJob) => {
    upsertJob(job);
    setActiveJobId(job.id);
  };

  const handleGoToMyClips = (projectId?: string) => {
    if (projectId) setSelectedProjectId(projectId);
    setSection("clips");
  };

  const handleOpenClipInEditor = (jobId: string, clipIndex: number) => {
    setEditorJobId(jobId);
    setEditorClipIndex(clipIndex);
    setSection("editor");
  };

  const handleDeleteClip = async (jobId: string, clipIndex: number) => {
    const res = await fetch(`/api/clip/${jobId}/${clipIndex}`, { method: "DELETE" });
    if (res.ok) {
      const data = (await res.json()) as { job: ProjectJob };
      upsertJob(data.job);
    }
  };

  const handleDeleteProject = async (jobId: string) => {
    const res = await fetch(`/api/jobs/${jobId}`, { method: "DELETE" });
    if (res.ok) {
      setJobs((prev) => prev.filter((j) => j.id !== jobId));
      if (activeJobId === jobId) setActiveJobId(null);
      if (selectedProjectId === jobId) setSelectedProjectId("all");
      if (editorJobId === jobId) {
        setEditorJobId(null);
        setEditorClipIndex(null);
      }
    }
  };

  const handleRenameProject = async (jobId: string, name: string) => {
    const res = await fetch(`/api/jobs/${jobId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });
    if (res.ok) {
      const data = (await res.json()) as { job: ProjectJob };
      upsertJob(data.job);
    }
  };

  const activeJob = jobs.find((j) => j.id === activeJobId) || null;

  return (
    <div className="min-h-screen flex flex-col bg-[#09090B] text-zinc-100">
      {/* 3-Zone Top Bar */}
      <header className="sticky top-0 z-40 border-b border-zinc-800/80 bg-[#09090B]/95 backdrop-blur-sm">
        <div className="max-w-[1600px] mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-8">
          <button
            type="button"
            onClick={() => setSection("create")}
            className="font-display text-base font-bold tracking-tight text-zinc-100 whitespace-nowrap shrink-0 cursor-pointer"
          >
            ClipStream
          </button>

          <nav className="flex items-center gap-6 sm:gap-8 text-sm font-medium">
            {[
              { id: "create", label: "Crear Clips" },
              { id: "clips", label: "Mis Clips" },
              { id: "editor", label: "Editor" },
            ].map((item) => {
              const active = section === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSection(item.id as MainSection)}
                  className={`relative py-4 text-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active ? "text-zinc-100" : "text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  {item.label}
                  {active && (
                    <span className="absolute left-0 right-0 bottom-0 h-0.5 bg-[#E5A93C]" />
                  )}
                </button>
              );
            })}
          </nav>

          <div className="shrink-0">
            <button
              type="button"
              onClick={() => {
                setActiveJobId(null);
                setSection("create");
              }}
              className="px-4 py-1.5 rounded-lg bg-[#E5A93C] hover:bg-[#EEB955] text-[#09090B] text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Nuevo Video
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1">
        <ErrorBoundary
          onReset={() => {
            setSection("create");
          }}
        >
          {section === "create" && (
            <CreateClipsView
              activeJob={activeJob}
              onJobStarted={handleJobStarted}
              onJobUpdated={upsertJob}
              onGoToMyClips={handleGoToMyClips}
              onOpenClipInEditor={handleOpenClipInEditor}
            />
          )}

          {section === "clips" && (
            <MyClipsView
              jobs={jobs}
              selectedProjectId={selectedProjectId}
              onSelectProject={setSelectedProjectId}
              onEditClip={handleOpenClipInEditor}
              onDeleteClip={handleDeleteClip}
              onDeleteProject={handleDeleteProject}
              onRenameProject={handleRenameProject}
              onGoToCreate={() => {
                setActiveJobId(null);
                setSection("create");
              }}
            />
          )}

          {section === "editor" && (
            <Suspense
              fallback={
                <div className="max-w-3xl mx-auto px-4 py-20 flex flex-col items-center justify-center gap-3 text-sm text-zinc-400">
                  <Loader2 size={22} className="animate-spin text-[#E5A93C]" />
                  <span>Cargando editor de OpenShorts...</span>
                </div>
              }
            >
              <OpenShortsEditorView
                jobs={jobs}
                selectedJobId={editorJobId}
                selectedClipIndex={editorClipIndex}
                onSelectClip={(jid, cidx) => {
                  setEditorJobId(jid);
                  setEditorClipIndex(cidx);
                }}
                onJobUpdated={upsertJob}
                onGoToCreate={() => {
                  setActiveJobId(null);
                  setSection("create");
                }}
                onGoToMyClips={() => setSection("clips")}
              />
            </Suspense>
          )}
        </ErrorBoundary>
      </main>

      {/* Minimal Footer with OpenShorts MIT Attribution */}
      <footer className="border-t border-zinc-900 py-4 px-4 sm:px-6 text-center text-xs text-zinc-500">
        <span>ClipStream Studio</span>
        <span className="mx-2" aria-hidden="true">·</span>
        <span>Motor de edición y composiciones basado en OpenShorts (Licencia MIT)</span>
      </footer>
    </div>
  );
}
