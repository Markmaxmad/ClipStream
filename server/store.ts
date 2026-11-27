import fs from "node:fs/promises";
import path from "node:path";
import type { ClipItem, ProjectJob } from "../src/types/studio.ts";

export interface UploadRecord {
  id: string;
  filename: string;
  originalName: string;
  filePath: string;
  sizeBytes: number;
  createdAt: string;
}

interface StoreData {
  jobs: Record<string, ProjectJob>;
  uploads: Record<string, UploadRecord>;
}

export const DATA_DIR = path.resolve(process.cwd(), "data");
export const UPLOADS_DIR = path.join(DATA_DIR, "uploads");
export const JOBS_DIR = path.join(DATA_DIR, "jobs");
const STORE_PATH = path.join(DATA_DIR, "store.json");

let cache: StoreData | null = null;
let writeChain: Promise<void> = Promise.resolve();

export async function initStore(): Promise<void> {
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.mkdir(UPLOADS_DIR, { recursive: true });
  await fs.mkdir(JOBS_DIR, { recursive: true });

  try {
    const raw = await fs.readFile(STORE_PATH, "utf-8");
    const parsed = JSON.parse(raw) as Partial<StoreData>;
    cache = {
      jobs: parsed.jobs ?? {},
      uploads: parsed.uploads ?? {},
    };
    // Recover interrupted processing jobs after restart
    for (const job of Object.values(cache.jobs)) {
      if (job.status === "queued" || job.status === "processing") {
        job.status = "failed";
        job.stage = "failed";
        job.error = "El servidor se reinició durante el procesamiento.";
        job.message = "Procesamiento interrumpido por reinicio";
      }
    }
    await persistStore();
  } catch {
    cache = { jobs: {}, uploads: {} };
    await persistStore();
  }
}

async function persistStore(): Promise<void> {
  if (!cache) return;
  const snapshot = JSON.stringify(cache, null, 2);
  writeChain = writeChain.then(async () => {
    const tmpPath = `${STORE_PATH}.tmp`;
    await fs.writeFile(tmpPath, snapshot, "utf-8");
    await fs.rename(tmpPath, STORE_PATH);
  });
  await writeChain;
}

function ensureCache(): StoreData {
  if (!cache) {
    cache = { jobs: {}, uploads: {} };
  }
  return cache;
}

export function listJobs(): ProjectJob[] {
  const data = ensureCache();
  return Object.values(data.jobs).sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  );
}

export function getJob(jobId: string): ProjectJob | undefined {
  return ensureCache().jobs[jobId];
}

export async function saveJob(job: ProjectJob): Promise<void> {
  const data = ensureCache();
  job.updatedAt = new Date().toISOString();
  data.jobs[job.id] = job;
  await persistStore();
}

export async function updateJob(
  jobId: string,
  updater: (job: ProjectJob) => void
): Promise<ProjectJob | undefined> {
  const job = getJob(jobId);
  if (!job) return undefined;
  updater(job);
  await saveJob(job);
  return job;
}

export async function deleteJob(jobId: string): Promise<boolean> {
  const data = ensureCache();
  if (!data.jobs[jobId]) return false;
  delete data.jobs[jobId];
  await persistStore();
  const jobDir = path.join(JOBS_DIR, jobId);
  await fs.rm(jobDir, { recursive: true, force: true }).catch(() => {});
  return true;
}

export function getClip(jobId: string, clipIndex: number): { job: ProjectJob; clip: ClipItem } | undefined {
  const job = getJob(jobId);
  if (!job) return undefined;
  const clip = job.clips.find((c) => c.index === clipIndex);
  if (!clip) return undefined;
  return { job, clip };
}

export async function saveUpload(record: UploadRecord): Promise<void> {
  const data = ensureCache();
  data.uploads[record.id] = record;
  await persistStore();
}

export function getUpload(uploadId: string): UploadRecord | undefined {
  return ensureCache().uploads[uploadId];
}
