import { createDryRunAdapter } from "./dry-run.js";
import { createInstagramAdapter } from "./instagram.js";
import { createXAdapter } from "./x.js";

export function createAdapters(config, fetchImpl = fetch) {
  const adapters = new Map();

  for (const platform of config.enabledPlatforms) {
    if (config.publishMode === "dry-run") {
      adapters.set(platform, createDryRunAdapter(platform));
    } else if (platform === "x") {
      adapters.set("x", createXAdapter({
        ...config.x,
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
