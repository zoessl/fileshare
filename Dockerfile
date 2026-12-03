FROM oven/bun:1.4.4

WORKDIR /app

COPY package.json bun.lock bunfig.toml ./
RUN bun install --frozen-lockfile

COPY tsconfig.json ./
COPY src ./src
RUN bun run build

ENV PORT=3000
EXPOSE 3000

CMD ["bun", "dist/node.mjs"]
