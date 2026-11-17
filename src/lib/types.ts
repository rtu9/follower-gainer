export type Platform = "x" | "linkedin" | "instagram";
export type PublishMode = "dry-run" | "live";
export interface SocialAccount { id: string; platform: Platform; accessToken?: string; authorUrn?: string; instagramAccountId?: string; enabled?: boolean }
export interface TrendSource { id: string; kind: "hackernews" | "json"; url: string; region?: string; bearerToken?: string }
export interface Trend { id: string; sourceId: string; title: string; text: string; url: string; publishedAt: string; engagement: number; region: string; imageUrl?: string }
export interface LlmSettings { baseUrl: string; apiKey: string; model: string; prompt: string }
export interface AppConfig {
  mode: PublishMode; accounts: SocialAccount[]; sources: TrendSource[];
  maxAgeHours: number; minEngagement: number; postsPerAccount: number; maxPostsPerRun: number;
  maxSourceRequests: number; requestTimeoutMs: number; minPublishIntervalMs: number;
  linkedinVersion?: string; graphVersion?: string; llm?: LlmSettings
}
export interface PublishResult {
  accountId: string; platform: Platform; trendId: string;
  status: "dry-run" | "published" | "skipped" | "rate-limited" | "failed" | "uncertain"; postId?: string; reason?: string
}
export interface RunReport {
  mode: PublishMode; startedAt: string; completedAt: string; trendsFound: number;
  trendsEligible: number; sourcesChecked: number; sourceErrors: string[]; results: PublishResult[]
}
