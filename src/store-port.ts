import type { Job, JobStatus, Post, PublishResult } from "./types.ts";
export type SyncOrAsync<T> = T | Promise<T>;
export interface PublishingStore {
  ready?(): Promise<void>;
  ping(): SyncOrAsync<boolean>;
  enqueue(key: string, post: Post, now?: number): SyncOrAsync<{ job: Job; created: boolean }>;
  getById(id: string): SyncOrAsync<Job | null>;
  claimNext(now?: number): SyncOrAsync<Job | null>;
  markPublished(id: string, result: PublishResult, now?: number): SyncOrAsync<Job>;
  reschedule(id: string, message: string, when: number, now?: number): SyncOrAsync<Job>;
  markFailed(id: string, message: string, now?: number): SyncOrAsync<Job>;
  recoverStaleProcessing(cutoff: number, now?: number): SyncOrAsync<number>;
  publishingSummary(): SyncOrAsync<{
    total: number; byStatus: Record<JobStatus, number>; byPlatform: Record<string, number>;
  }>;
  listRecent(limit: number, status?: JobStatus): SyncOrAsync<Job[]>;
  reconcilePublished(id: string, confirmedPostId: string, now?: number): SyncOrAsync<Job | null>;
  close(): SyncOrAsync<void>;
}
