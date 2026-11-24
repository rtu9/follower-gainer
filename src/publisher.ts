import type { PublisherAdapter } from "./types.ts";
import type { PublishingStore } from "./store-port.ts";

function safeErrorMessage(error: unknown): string {
  if (!error) return "Unknown publish error";
  if (error instanceof Error && error.name === "UpstreamError") return error.message;
  return "Publisher adapter failed";
}

export class PublisherWorker {
  readonly store: PublishingStore;
  readonly adapters: ReadonlyMap<string, PublisherAdapter>;
  readonly maxAttempts: number;
  readonly retryBaseDelayMs: number;
  readonly logger: Pick<Console, "info" | "warn" | "error">;
  private timer: NodeJS.Timeout | null;
  private running: boolean;
  constructor({ store, adapters, maxAttempts, retryBaseDelayMs, logger = console }: { store: PublishingStore; adapters: ReadonlyMap<string, PublisherAdapter>; maxAttempts: number; retryBaseDelayMs: number; logger?: Pick<Console, "info" | "warn" | "error"> }) {
    this.store = store;
    this.adapters = adapters;
    this.maxAttempts = maxAttempts;
    this.retryBaseDelayMs = retryBaseDelayMs;
    this.logger = logger;
    this.timer = null;
    this.running = false;
  }

  async processOne(now = Date.now()): Promise<boolean> {
    const job = await this.store.claimNext(now);
    if (!job) return false;

    const adapter = this.adapters.get(job.post.platform);
    if (!adapter) {
      await this.store.markFailed(job.id, "Platform is not enabled", now);
      return true;
    }

    let result: Awaited<ReturnType<PublisherAdapter["publish"]>>;
    try {
      result = await adapter.publish(job.post, job);
    } catch (error) {
      const retriable = Boolean(error && typeof error === "object" && "retriable" in error && error.retriable);
      const message = safeErrorMessage(error);

      if (retriable && job.attemptCount < this.maxAttempts) {
        const delay = Math.min(
          this.retryBaseDelayMs * 2 ** Math.max(0, job.attemptCount - 1),
          60000
        );
        await this.store.reschedule(job.id, message, Date.now() + delay, Date.now());
        this.logger.warn?.("publish_retry_scheduled", {
          jobId: job.id,
          platform: job.post.platform,
          attempt: job.attemptCount,
          delayMs: delay
        });
      } else {
        await this.store.markFailed(job.id, message, Date.now());
        this.logger.error?.("publish_failed", {
          jobId: job.id,
          platform: job.post.platform,
          attempt: job.attemptCount
        });
      }
      return true;
    }
    // A failed local write after provider acceptance requires reconciliation.
    await this.store.markPublished(job.id, result, Date.now());
    this.logger.info?.("publish_succeeded", {
      jobId: job.id,
      platform: job.post.platform,
      attempt: job.attemptCount
    });
    return true;
  }

  async kick(now = Date.now()): Promise<boolean> {
    if (this.running) return false;
    this.running = true;

    try {
      return await this.processOne(now);
    } finally {
      this.running = false;
    }
  }

  start(intervalMs: number): void {
    if (this.timer) return;

    this.timer = setInterval(() => {
      this.kick().catch(() => {
        this.logger.error?.("worker_tick_failed");
      });
    }, intervalMs);

    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
