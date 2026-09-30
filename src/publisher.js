function safeErrorMessage(error) {
  if (!error) return "Unknown publish error";
  if (error.name === "UpstreamError") return error.message;
  return "Publisher adapter failed";
}

export class PublisherWorker {
  constructor({ store, adapters, maxAttempts, retryBaseDelayMs, logger = console }) {
    this.store = store;
    this.adapters = adapters;
    this.maxAttempts = maxAttempts;
    this.retryBaseDelayMs = retryBaseDelayMs;
    this.logger = logger;
    this.timer = null;
    this.running = false;
  }

  async processOne(now = Date.now()) {
    const job = this.store.claimNext(now);
    if (!job) return false;

    const adapter = this.adapters.get(job.post.platform);
    if (!adapter) {
      this.store.markFailed(job.id, "Platform is not enabled", now);
      return true;
    }

    try {
      const result = await adapter.publish(job.post, job);
      this.store.markPublished(job.id, result, Date.now());
      this.logger.info?.("publish_succeeded", {
        jobId: job.id,
        platform: job.post.platform,
        attempt: job.attemptCount
      });
    } catch (error) {
      const retriable = Boolean(error && error.retriable);
      const message = safeErrorMessage(error);

      if (retriable && job.attemptCount < this.maxAttempts) {
        const delay = Math.min(
          this.retryBaseDelayMs * 2 ** Math.max(0, job.attemptCount - 1),
          60000
        );
        this.store.reschedule(job.id, message, Date.now() + delay, Date.now());
        this.logger.warn?.("publish_retry_scheduled", {
          jobId: job.id,
          platform: job.post.platform,
          attempt: job.attemptCount,
          delayMs: delay
        });
      } else {
        this.store.markFailed(job.id, message, Date.now());
        this.logger.error?.("publish_failed", {
          jobId: job.id,
          platform: job.post.platform,
          attempt: job.attemptCount
        });
      }
    }

    return true;
  }

  async kick(now = Date.now()) {
    if (this.running) return false;
    this.running = true;

    try {
      return await this.processOne(now);
    } finally {
      this.running = false;
    }
  }

  start(intervalMs) {
    if (this.timer) return;

    this.timer = setInterval(() => {
      this.kick().catch((error) => {
        this.logger.error?.("worker_tick_failed", {
          message: error && error.message ? error.message : "unknown"
        });
      });
    }, intervalMs);

    this.timer.unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
