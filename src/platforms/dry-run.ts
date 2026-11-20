import type { Job, Platform, Post, PublisherAdapter } from "../types.ts";

export function createDryRunAdapter(platform: Platform): PublisherAdapter {
  return {
    async publish(post: Post, job: Job) {
      return {
        platform,
        platformPostId: "dry-run-" + job.id,
        dryRun: true,
        scheduledAt: post.scheduledAt
      };
    }
  };
}
