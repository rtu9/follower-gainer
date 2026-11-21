import type { AppConfig, Platform, PublisherAdapter } from "../types.ts";
import { createDryRunAdapter } from "./dry-run.ts";
import { createInstagramAdapter } from "./instagram.ts";
import { createXAdapter } from "./x.ts";
import { createLinkedInAdapter } from "./linkedin.ts";

export function createAdapters(config: AppConfig, fetchImpl: typeof fetch = fetch): Map<Platform, PublisherAdapter> {
  const adapters = new Map<Platform, PublisherAdapter>();

  for (const platform of config.enabledPlatforms) {
    if (config.publishMode === "dry-run") {
      adapters.set(platform, createDryRunAdapter(platform));
    } else if (platform === "x") {
      adapters.set("x", createXAdapter({
        ...config.x,
        requestTimeoutMs: config.requestTimeoutMs
      }, fetchImpl));
    } else if (platform === "linkedin") {
      adapters.set("linkedin", createLinkedInAdapter({
        ...config.linkedin,
        requestTimeoutMs: config.requestTimeoutMs
      }, fetchImpl));
    } else if (platform === "instagram") {
      adapters.set("instagram", createInstagramAdapter({
        ...config.instagram,
        requestTimeoutMs: config.requestTimeoutMs
      }, fetchImpl));
    }
  }

  return adapters;
}
