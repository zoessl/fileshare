import { createHandler } from "./app.ts";
import { createDb } from "./db.ts";
import service from "./service.ts";

function envInt(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

function databaseUrlFromEnv(): string | undefined {
  return (
    process.env.DATABASE_URL || process.env.POSTGRES_URL || process.env.PGURL
  );
}

let databaseUrl = databaseUrlFromEnv();
if (!databaseUrl) {
  try {
    const { db } = service.load();
    databaseUrl = db.url;
  } catch {
    databaseUrl = undefined;
  }
}

let port = envInt("PORT", 3000);
try {
  port = service.port();
} catch {
  port = envInt("PORT", 3000);
}

const db = databaseUrl
  ? createDb(databaseUrl, {
      capBytes: envInt("STORAGE_CAP_BYTES", 2147483648),
      poolMax: envInt("PGPOOL_MAX", 5),
    })
  : null;

const handler = createHandler({
  db,
  maxFileSize: envInt("MAX_FILE_SIZE", 10 * 1024 * 1024),
  adminToken: process.env.ADMIN_TOKEN || undefined,
  maxConcurrentUploads: envInt("MAX_CONCURRENT_UPLOADS", 2),
});

Bun.serve({
  port,
  hostname: process.env.HOST || "0.0.0.0",
  fetch: handler,
});

console.log(`[文件快传] 已启动，监听 ${process.env.HOST || "0.0.0.0"}:${port}`);
