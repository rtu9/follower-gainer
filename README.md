# Follower Gainer

A production-oriented publisher for **text and standard social-media posts**.

## Scope

This project targets networks such as X/Twitter and Instagram for normal feed-style text and media posts. It is intentionally **not** a YouTube, TikTok, short-form-video, or creator-platform content-generation project.

The service will focus on:

- validating and scheduling posts;
- publishing through explicit platform adapters;
- safe retries and idempotency;
- dry-run support for development and CI;
- configuration through environment variables without committed credentials;
- automated tests and GitHub Actions validation.

Implementation and deployment documentation will be added as the production baseline is built.
