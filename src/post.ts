import type { Post, PostMedia } from "./types.ts";

const MAX_SCHEDULE_AHEAD_MS = 365 * 24 * 60 * 60 * 1000;
const HTTPS_URL = /^https:\/\//i;

export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ValidationError";
  }
}

function normalizeMedia(value: unknown): PostMedia[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new ValidationError("media must be an array");
  if (value.length > 10) throw new ValidationError("media cannot contain more than 10 items");

  return value.map((item: unknown, index: number) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new ValidationError("media[" + index + "] must be an object");
    }
    const media = item as Record<string, unknown>;
    if (media.type !== undefined && media.type !== "image") {
      throw new ValidationError("Only image media is supported");
    }
    if (typeof media.url !== "string" || !HTTPS_URL.test(media.url)) {
      throw new ValidationError("media[" + index + "].url must be an HTTPS URL");
    }

    const altText = media.altText === undefined ? "" : media.altText;
    if (typeof altText !== "string" || altText.length > 1000) {
      throw new ValidationError("media[" + index + "].altText must be a string up to 1000 characters");
    }
    return { type: "image" as const, url: media.url, altText };
  });
}

export function validatePost(input: unknown, now = Date.now()): Post {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new ValidationError("Request body must be an object");
  }

  const raw = input as Record<string, unknown>;
  const platform = raw.platform;
  if (platform !== "x" && platform !== "instagram" && platform !== "linkedin") {
    throw new ValidationError("platform must be x, instagram or linkedin");
  }

  const text = raw.text === undefined ? "" : raw.text;
  if (typeof text !== "string") throw new ValidationError("text must be a string");
  if (text.length > 10000) throw new ValidationError("text is too long");

  const media = normalizeMedia(raw.media);
  if (text.trim().length === 0 && media.length === 0) {
    throw new ValidationError("A post needs text or media");
  }

  let scheduledAt = null;
  if (raw.scheduledAt !== undefined && raw.scheduledAt !== null) {
    if (typeof raw.scheduledAt !== "string") {
      throw new ValidationError("scheduledAt must be an ISO-8601 string");
    }
    const scheduledAtMs = Date.parse(raw.scheduledAt);
    if (!Number.isFinite(scheduledAtMs)) throw new ValidationError("scheduledAt is invalid");
    if (scheduledAtMs > now + MAX_SCHEDULE_AHEAD_MS) {
      throw new ValidationError("scheduledAt cannot be more than 365 days ahead");
    }
    scheduledAt = new Date(scheduledAtMs).toISOString();
  }

  if (platform === "x") {
    if (text.length === 0) throw new ValidationError("X posts require text");
    if (text.length > 280) {
      throw new ValidationError("X text posts are limited to 280 characters in this service");
    }
    if (media.length > 0) {
      throw new ValidationError("X media upload is not implemented yet; use a text post");
    }
  }

  if (platform === "linkedin") {
    if (text.trim().length === 0) throw new ValidationError("LinkedIn posts require text");
    if (text.length > 3000) throw new ValidationError("LinkedIn text posts are limited to 3000 characters");
    if (media.length > 0) {
      throw new ValidationError("LinkedIn media upload is not implemented yet; use a text post");
    }
  }

  if (platform === "instagram") {
    if (media.length !== 1) {
      throw new ValidationError("Instagram publishing currently requires exactly one image");
    }
    if (text.length > 2200) {
      throw new ValidationError("Instagram captions are limited to 2200 characters in this service");
    }
  }

  return Object.freeze({
    platform,
    text,
    media,
    scheduledAt
  });
}
