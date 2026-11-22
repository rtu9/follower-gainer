import assert from "node:assert/strict";
import test from "node:test";
import { ValidationError, validatePost } from "../src/post.ts";

const NOW = Date.parse("2026-09-30T00:00:00.000Z");

test("accepts a normal X text post without injecting a timestamp", () => {
  const post = validatePost({ platform: "x", text: "hello" }, NOW);
  assert.equal(post.platform, "x");
  assert.equal(post.text, "hello");
  assert.deepEqual(post.media, []);
  assert.equal(post.scheduledAt, null);
});

test("normalizes an explicit schedule", () => {
  const post = validatePost(
    {
      platform: "x",
      text: "later",
      scheduledAt: "2026-10-01T12:00:00Z"
    },
    NOW
  );
  assert.equal(post.scheduledAt, "2026-10-01T12:00:00.000Z");
});

test("rejects X text over the supported service limit", () => {
  assert.throws(
    () => validatePost({ platform: "x", text: "x".repeat(281) }, NOW),
    ValidationError
  );
});

test("does not pretend X media upload exists", () => {
  assert.throws(
    () =>
      validatePost(
        {
          platform: "x",
          text: "image",
          media: [{ url: "https://example.com/image.jpg" }]
        },
        NOW
      ),
    /not implemented/
  );
});

test("accepts an Instagram image with caption", () => {
  const post = validatePost(
    {
      platform: "instagram",
      text: "caption",
      media: [
        {
          url: "https://cdn.example.com/photo.jpg",
          altText: "A photo"
        }
      ]
    },
    NOW
  );

  assert.equal(post.media.length, 1);
  assert.equal(post.media[0].type, "image");
});

test("Instagram requires exactly one HTTPS image", () => {
  assert.throws(
    () => validatePost({ platform: "instagram", text: "caption" }, NOW),
    /exactly one image/
  );
  assert.throws(
    () =>
      validatePost(
        {
          platform: "instagram",
          media: [{ url: "http://example.com/photo.jpg" }]
        },
        NOW
      ),
    /HTTPS URL/
  );
});

test("scheduled posts cannot be more than a year ahead", () => {
  assert.throws(
    () =>
      validatePost(
        {
          platform: "x",
          text: "later",
          scheduledAt: "2028-10-01T00:00:00.000Z"
        },
        NOW
      ),
    /365 days/
  );
});

test("LinkedIn text-only post is accepted and unsupported media is rejected", () => {
  const validated = validatePost({ platform: "linkedin", text: "A professional update" }, NOW);
  assert.equal(validated.platform, "linkedin");
  assert.equal(validated.media.length, 0);
  assert.throws(() => validatePost({ platform: "linkedin", text: "  " }, NOW), /require text/);
  assert.throws(() => validatePost({ platform: "linkedin", text: "x".repeat(3001) }, NOW), /3000/);
  assert.throws(() => validatePost({
    platform: "linkedin", text: "hello", media: [{ url: "https://example.test/image.png" }]
  }, NOW), /not implemented/);
});

test("omitted or null schedule queues immediately instead of rejecting the post", () => {
  const immediate = validatePost({ platform: "x", text: "A permitted text update" }, NOW);
  const explicitNull = validatePost({
    platform: "x", text: "A permitted text update", scheduledAt: null,
  }, NOW);
  assert.equal(immediate.scheduledAt, null);
  assert.equal(explicitNull.scheduledAt, null);
});
