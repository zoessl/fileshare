import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { createHandler } from "./app.ts";
import { createDb } from "./db.ts";

function envInt(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

const databaseUrl =
  process.env.DATABASE_URL || process.env.POSTGRES_URL || process.env.PGURL;
const capBytes = envInt("STORAGE_CAP_BYTES", 2147483648);
const db = databaseUrl
  ? createDb(databaseUrl, {
      capBytes,
      poolMax: envInt("PGPOOL_MAX", 5),
    })
  : null;

if (!db) {
  console.error(
    "[文件快传] 未设置 DATABASE_URL，/healthz 可用，文件接口会返回 503",
  );
}

const handler = createHandler({
  db,
  maxFileSize: envInt("MAX_FILE_SIZE", 10 * 1024 * 1024),
  adminToken: process.env.ADMIN_TOKEN || undefined,
  maxConcurrentUploads: envInt("MAX_CONCURRENT_UPLOADS", 2),
});

async function toFetchRequest(req: IncomingMessage): Promise<Request> {
  const host = req.headers.host || "localhost";
  const url = new URL(req.url || "/", `http://${host}`);
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (Array.isArray(value)) headers.set(name, value.join(", "));
    else if (value) headers.set(name, value);
  }
  const method = req.method || "GET";
  const init: RequestInit & { duplex?: "half" } = { method, headers };
  if (method !== "GET" && method !== "HEAD") {
    init.body = Readable.toWeb(req) as unknown as ReadableStream;
    init.duplex = "half";
  }
  return new Request(url, init);
}

async function sendResponse(
  req: IncomingMessage,
  res: ServerResponse,
  response: Response,
): Promise<void> {
  const headers: Record<string, string> = {};
  response.headers.forEach((value, name) => {
    headers[name] = value;
  });
  res.writeHead(response.status, headers);
  if (req.method === "HEAD" || !response.body) {
    res.end();
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const stream = Readable.fromWeb(
      response.body as unknown as Parameters<typeof Readable.fromWeb>[0],
    );
    stream.on("error", reject);
    res.on("finish", resolve);
    res.on("error", reject);
    stream.pipe(res);
  });
}

const server = createServer(async (req, res) => {
  try {
    const request = await toFetchRequest(req);
    const response = await handler(request);
    await sendResponse(req, res, response);
  } catch (err) {
    console.error("[文件快传]", err);
    if (!res.headersSent) {
      res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
    }
    res.end(JSON.stringify({ error: "服务器出错，请稍后再试" }));
  }
});

const port = envInt("PORT", 3000);
const host = process.env.HOST || "0.0.0.0";

server.listen(port, host, () => {
  console.log(`[文件快传] 已启动，监听 ${host}:${port}`);
});

async function shutdown(): Promise<void> {
  server.close();
  await db?.close().catch(() => undefined);
  process.exit(0);
}

process.on("SIGTERM", () => void shutdown());
process.on("SIGINT", () => void shutdown());
