import { EventEmitter } from "node:events";

class ConcurrencyQueue {
  private readonly maxConcurrency: number;
  private running = 0;
  private waiting: Array<() => void> = [];

  constructor(maxConcurrency: number) {
    this.maxConcurrency = Math.max(1, maxConcurrency);
  }

  get stats() {
    return {
      running: this.running,
      queued: this.waiting.length,
      maxConcurrency: this.maxConcurrency,
    };
  }

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.running >= this.maxConcurrency) {
      await new Promise<void>((resolve) => {
        this.waiting.push(resolve);
      });
    }
    this.running += 1;
    try {
      return await task();
    } finally {
      this.running -= 1;
      const next = this.waiting.shift();
      if (next) next();
    }
  }
}

const maxJobs = Number.parseInt(process.env.MAX_CONCURRENT_JOBS || "2", 10);
const maxRenders = Number.parseInt(process.env.MAX_CONCURRENT_RENDERS || "3", 10);

export const jobQueue = new ConcurrencyQueue(Number.isFinite(maxJobs) ? maxJobs : 2);
export const renderQueue = new ConcurrencyQueue(Number.isFinite(maxRenders) ? maxRenders : 3);

export const jobEvents = new EventEmitter();
jobEvents.setMaxListeners(100);

export function emitJobUpdate(jobId: string, payload: unknown): void {
  jobEvents.emit(`job:${jobId}`, payload);
}
