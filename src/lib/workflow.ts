import { discover, selectTrends } from "./discovery.ts";
import { reviewTrend } from "./llm.ts";
import { formatPost } from "./publish.ts";
import type { publishPost } from "./publish.ts";
import type { AppConfig, RunReport, PublishResult } from "./types.ts";
export type DiscoverFn = typeof discover;
export type ReviewFn = typeof reviewTrend;
export type PublishFn = typeof publishPost;

export async function runWorkflow(
  config: AppConfig,
  deps: { discover?: DiscoverFn; review?: ReviewFn; publishOnce?: PublishFn; now?: () => number; sleep?: (ms: number) => Promise<void> } = {}
): Promise<RunReport> {
  // Timer and HTTP triggers are multi-instance. Live posting without a durable
  // account/source reservation and recovery ledger would repeat writes each run.
  // Only an execution adapter backed by such a ledger may enable live dispatch.
  if (config.mode === "live" && !deps.publishOnce) {
    throw new Error("durable_publish_ledger_unconfigured");
  }
  const now = deps.now || Date.now;
  const startedAt = new Date(now()).toISOString();
  const discovered = await (deps.discover || discover)(config);
  const eligible = selectTrends(discovered.trends, config.maxAgeHours, config.minEngagement, now());
  const results: PublishResult[] = [];
  let lastWriteAt = 0;
  accountLoop: for (const account of config.accounts) {
    let attempted = 0;
    for (const trend of eligible) {
      if (attempted >= config.postsPerAccount || results.length >= config.maxPostsPerRun) break;
      if (account.platform === "instagram" && !trend.imageUrl) continue;
      const original = formatPost(trend, account.platform);
      const review = await (deps.review || reviewTrend)(trend, original, config.llm, config.requestTimeoutMs);
      if (review.action === "discard") {
        results.push({ accountId: account.id, platform: account.platform, trendId: trend.id, status: "skipped", reason: review.reason });
        continue;
      }
      if (lastWriteAt && config.minPublishIntervalMs) {
        const elapsed = now() - lastWriteAt;
        if (elapsed < config.minPublishIntervalMs) {
          await (deps.sleep || ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))))(config.minPublishIntervalMs - elapsed);
        }
      }
      const publishText = formatPost({ ...trend, title: review.text.split("\n\nSource: ")[0]?.trim() || trend.title }, account.platform);
      const outcome = config.mode === "dry-run"
        ? { status: "dry-run" as const, reason: review.reason }
        : await deps.publishOnce!(account, trend, publishText, config);
      lastWriteAt = now();
      results.push({ accountId: account.id, platform: account.platform, trendId: trend.id, ...outcome });
      attempted++;
      if (outcome.status === "uncertain") break accountLoop;
      if (outcome.status === "rate-limited") break;
    }
    if (results.length >= config.maxPostsPerRun) break;
  }
  return {
    mode: config.mode, startedAt, completedAt: new Date(now()).toISOString(), trendsFound: discovered.trends.length,
    trendsEligible: eligible.length, sourcesChecked: discovered.sourcesChecked, sourceErrors: discovered.errors, results
  };
}
