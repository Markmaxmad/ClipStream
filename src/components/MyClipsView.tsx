import React, { useMemo, useState } from "react";
import {
  Download,
  Film,
  FolderOpen,
  Pencil,
  Plus,
  Search,
  Scissors,
  Trash2,
} from "lucide-react";
import type { ProjectJob } from "../types/studio";

interface MyClipsViewProps {
  jobs: ProjectJob[];
  selectedProjectId: string | "all";
  onSelectProject: (id: string | "all") => void;
  onEditClip: (jobId: string, clipIndex: number) => void;
  onDeleteClip: (jobId: string, clipIndex: number) => Promise<void>;
  onDeleteProject: (jobId: string) => Promise<void>;
  onRenameProject: (jobId: string, name: string) => Promise<void>;
  onGoToCreate: () => void;
}

export default function MyClipsView({
  jobs,
  selectedProjectId,
  onSelectProject,
  onEditClip,
  onDeleteClip,
  onDeleteProject,
  onRenameProject,
  onGoToCreate,
}: MyClipsViewProps) {
  const [search, setSearch] = useState("");
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameText, setRenameText] = useState("");

  const projectsWithClips = useMemo(
    () => jobs.filter((j) => j.clips.length > 0 || j.status === "processing" || j.status === "queued"),
    [jobs]
  );

  const visibleJobs = useMemo(() => {
    const base =
      selectedProjectId === "all"
        ? projectsWithClips
        : projectsWithClips.filter((j) => j.id === selectedProjectId);

    if (!search.trim()) return base;
    const q = search.trim().toLowerCase();
    return base
      .map((j) => ({
        ...j,
        clips: j.clips.filter(
          (c) =>
            c.title.toLowerCase().includes(q) ||
            c.reason.toLowerCase().includes(q) ||
            j.name.toLowerCase().includes(q)
        ),
      }))
      .filter((j) => j.clips.length > 0 || j.name.toLowerCase().includes(q));
  }, [projectsWithClips, selectedProjectId, search]);

  const totalClips = useMemo(
    () => projectsWithClips.reduce((acc, j) => acc + j.clips.length, 0),
    [projectsWithClips]
  );

  const startRename = (job: ProjectJob) => {
    setRenamingId(job.id);
    setRenameText(job.name);
  };

  const commitRename = async (jobId: string) => {
    const trimmed = renameText.trim();
    setRenamingId(null);
    if (trimmed) {
      await onRenameProject(jobId, trimmed);
    }
  };

  if (projectsWithClips.length === 0) {
    return (
      <div className="max-w-3xl mx-auto px-4 sm:px-6 py-20 text-center">
        <div className="mx-auto w-12 h-12 rounded-xl border border-zinc-800 bg-[#111114] flex items-center justify-center mb-5">
          <Film size={22} className="text-zinc-400" />
        </div>
        <h2 className="text-xl font-semibold text-zinc-100">Aún no hay clips generados</h2>
        <p className="mt-2 text-sm text-zinc-400 max-w-md mx-auto">
          Sube una grabación o introduce un enlace en Crear Clips para detectar los mejores momentos y editarlos.
        </p>
        <button
          type="button"
          onClick={onGoToCreate}
          className="mt-6 inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#E5A93C] hover:bg-[#EEB955] text-[#09090B] text-sm font-semibold transition-colors"
        >
          <Plus size={16} />
          Crear primer clip
        </button>
      </div>
    );
  }

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-8">
      {/* Header + Filter Controls */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-8">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-100">Mis Clips</h1>
          <p className="mt-1 text-xs text-zinc-400 font-mono-tabular">
            {projectsWithClips.length} {projectsWithClips.length === 1 ? "proyecto" : "proyectos"} · {totalClips} {totalClips === 1 ? "clip" : "clips"}
          </p>
        </div>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
          <div className="relative">
            <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar clip o proyecto..."
              className="w-full sm:w-64 rounded-lg border border-zinc-800 bg-[#111114] pl-9 pr-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-[#E5A93C]"
            />
          </div>

          <select
            value={selectedProjectId}
            onChange={(e) => onSelectProject(e.target.value)}
            className="rounded-lg border border-zinc-800 bg-[#111114] px-3 py-2 text-sm text-zinc-200 focus:outline-none focus:border-[#E5A93C]"
          >
            <option value="all">Todos los proyectos</option>
            {projectsWithClips.map((j) => (
              <option key={j.id} value={j.id}>
                {j.name} ({j.clips.length})
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Projects & Clips */}
      <div className="space-y-10">
        {visibleJobs.map((job) => (
          <section key={job.id} className="space-y-4">
            <div className="flex items-center justify-between gap-4 pb-3 border-b border-zinc-800/80">
              <div className="flex items-center gap-3 min-w-0">
                <FolderOpen size={17} className="text-[#E5A93C] shrink-0" />
                {renamingId === job.id ? (
                  <input
                    autoFocus
                    value={renameText}
                    onChange={(e) => setRenameText(e.target.value)}
                    onBlur={() => commitRename(job.id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") commitRename(job.id);
                      if (e.key === "Escape") setRenamingId(null);
                    }}
                    className="rounded border border-[#E5A93C] bg-[#09090B] px-2.5 py-1 text-sm font-medium text-zinc-100 focus:outline-none"
                  />
                ) : (
                  <h2 className="text-base font-medium text-zinc-100 truncate">{job.name}</h2>
                )}
                <span className="text-xs text-zinc-500 font-mono-tabular shrink-0">
                  {job.clips.length} clips · {job.config.aspectRatio}
                </span>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => startRename(job)}
                  className="p-1.5 rounded-md text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 transition-colors"
                  title="Renombrar proyecto"
                >
                  <Pencil size={14} />
                </button>
                <button
                  type="button"
                  onClick={() => onDeleteProject(job.id)}
                  className="p-1.5 rounded-md text-zinc-400 hover:text-red-400 hover:bg-zinc-800 transition-colors"
                  title="Eliminar proyecto"
                >
                  <Trash2 size={14} />
                </button>
              </div>
            </div>

            {job.clips.length === 0 ? (
              <p className="text-xs text-zinc-400 py-4">{job.message}</p>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-5">
                {job.clips.map((clip) => (
                  <article
                    key={clip.id}
                    className="rounded-xl border border-zinc-800 bg-[#111114] overflow-hidden flex flex-col"
                  >
                    {/* Video Preview */}
                    <div className="bg-black relative flex items-center justify-center aspect-[9/16] max-h-[380px]">
                      <video
                        src={clip.videoUrl}
                        controls
                        playsInline
                        preload="metadata"
                        className="w-full h-full object-contain"
                      />
                    </div>

                    {/* Info + Actions */}
                    <div className="p-4 flex-1 flex flex-col justify-between gap-3">
                      <div>
                        <h3 className="text-sm font-medium text-zinc-100 line-clamp-2">
                          {clip.title}
                        </h3>
                        <p className="mt-1.5 text-xs text-zinc-400 font-mono-tabular">
                          {clip.duration.toFixed(1)}s · {clip.aspectRatio}
                          {clip.subtitles.enabled && clip.subtitles.language !== "orig"
                            ? ` · Sub ${clip.subtitles.language.toUpperCase()}`
                            : clip.subtitles.enabled
                            ? " · Subtítulos"
                            : ""}
                        </p>
                      </div>

                      <div className="flex items-center gap-2 pt-2 border-t border-zinc-800/70">
                        <button
                          type="button"
                          onClick={() => onEditClip(job.id, clip.index)}
                          className="flex-1 inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-[#E5A93C] hover:bg-[#EEB955] text-[#09090B] text-xs font-semibold transition-colors whitespace-nowrap"
                        >
                          <Scissors size={13} />
                          Editar
                        </button>

                        <a
                          href={`/api/clip/${job.id}/${clip.index}/download`}
                          download
                          className="inline-flex items-center justify-center p-2 rounded-lg border border-zinc-800 bg-[#18181B] hover:border-zinc-600 text-zinc-200 transition-colors"
                          title="Descargar MP4"
                        >
                          <Download size={14} />
                        </a>

                        <button
                          type="button"
                          onClick={() => onDeleteClip(job.id, clip.index)}
                          className="inline-flex items-center justify-center p-2 rounded-lg border border-zinc-800 bg-[#18181B] hover:border-red-800 text-zinc-400 hover:text-red-400 transition-colors"
                          title="Eliminar clip"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>
        ))}
      </div>
    </div>
  );
}
