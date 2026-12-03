FROM oven/bun:1.4.5-alpine

WORKDIR /app

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

COPY index.ts drizzle.config.ts ./
COPY drizzle ./drizzle
COPY src ./src

ENV NODE_ENV=development
ENV PORT=3000
EXPOSE 3000

USER bun
CMD ["bun", "run", "index.ts"]
