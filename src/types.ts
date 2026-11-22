import type { TrendSource } from "./trends.ts";
export type Platform = "x" | "instagram" | "linkedin";
export type PublishMode = "dry-run" | "live";
export type PostMedia = { type: "image"; url: string; altText: string };
export type Post = Readonly<{ platform: Platform; text: string; media: PostMedia[]; scheduledAt: string | null }>;
export type PublishResult = { platform?: Platform; platformPostId: string; dryRun?: boolean; scheduledAt?: string | null; [key: string]: unknown };
export type JobStatus = "queued" | "processing" | "published" | "failed";
export type Job = {
  id: string; idempotencyKey: string; payloadHash: string; post: Post; status: JobStatus;
  scheduledAtMs: number; nextAttemptAtMs: number; attemptCount: number;
  result: PublishResult | null; lastError: string | null; createdAtMs: number; updatedAtMs: number;
};
export type PublisherAdapter = { publish(post: Post, job: Job): Promise<PublishResult> };
export type AppConfig = {
  publishMode: PublishMode; tenantOnly: boolean; enabledPlatforms: Platform[]; port: number; sqlitePath: string; databaseUrl: string | null;
  workerIntervalMs: number; maxPublishAttempts: number; retryBaseDelayMs: number;
  requestTimeoutMs: number; serviceApiKey: string | null; trendSources: TrendSource[];
  x: { accessToken: string | null; apiBaseUrl: string };
  instagram: { accessToken: string | null; accountId: string | null; graphVersion: string | null; apiBaseUrl: string };
  linkedin: { accessToken: string | null; authorUrn: string | null; apiVersion: string | null; apiBaseUrl: string };
};
