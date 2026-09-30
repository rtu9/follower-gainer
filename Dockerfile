FROM node:24-bookworm-slim

ENV NODE_ENV=production \
    PORT=3000 \
    SQLITE_PATH=/app/data/follower-gainer.sqlite

WORKDIR /app

COPY --chown=node:node package.json ./
COPY --chown=node:node src ./src

RUN mkdir -p /app/data && chown -R node:node /app

USER node

EXPOSE 3000

CMD ["node", "src/index.js"]
