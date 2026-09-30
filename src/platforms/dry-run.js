export function createDryRunAdapter(platform) {
  return {
    async publish(post, job) {
      return {
        platform,
        platformPostId: "dry-run-" + job.id,
        dryRun: true,
        scheduledAt: post.scheduledAt
      };
    }
  };
}
