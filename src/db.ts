import { randomUUID } from "node:crypto";
import { Pool } from "pg";

export interface FileListItem {
  code: string;
  filename: string;
  mime: string;
  size: number;
  downloads: number;
  created_at: string;
}

export interface FileDownload {
  filename: string;
  mime: string;
  size: number;
  data: Buffer;
}

export interface FileMeta {
  filename: string;
  mime: string;
  size: number;
}

export interface StorageStats {
  files: number;
  bytes: number;
  cap: number;
}

export class StorageFullError extends Error {
  constructor() {
    super("存储已满");
    this.name = "StorageFullError";
  }
}

export class DuplicateCodeError extends Error {
  constructor() {
    super("分享码重复");
    this.name = "DuplicateCodeError";
  }
}

export interface Db {
  ping(): Promise<void>;
  insertFile(input: {
    code: string;
    filename: string;
    mime: string;
    data: Buffer;
  }): Promise<string>;
  listFiles(): Promise<FileListItem[]>;
  stats(): Promise<StorageStats>;
  download(code: string): Promise<FileDownload | null>;
  peek(code: string): Promise<FileMeta | null>;
  deleteFile(code: string): Promise<boolean>;
  close(): Promise<void>;
}

interface CreateDbOptions {
  capBytes: number;
  poolMax?: number;
}

function toNumber(value: string | number | null | undefined): number {
  return Number(value ?? 0);
}

function isDuplicateCodeError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === "23505"
  );
}

export function createDb(databaseUrl: string, options: CreateDbOptions): Db {
  const pool = new Pool({
    connectionString: databaseUrl,
    max: options.poolMax ?? 5,
    idleTimeoutMillis: 10_000,
  });
  let tableReady: Promise<void> | null = null;

  async function ensureTable(): Promise<void> {
    if (!tableReady) {
      tableReady = pool
        .query(
          `CREATE TABLE IF NOT EXISTS files (
            id text PRIMARY KEY,
            code text UNIQUE NOT NULL,
            filename text NOT NULL,
            mime text NOT NULL DEFAULT 'application/octet-stream',
            size bigint NOT NULL,
            data bytea NOT NULL,
            downloads bigint NOT NULL DEFAULT 0,
            created_at timestamptz NOT NULL DEFAULT now()
          )`,
        )
        .then(() => undefined)
        .catch((err: unknown) => {
          tableReady = null;
          throw err;
        });
    }
    return tableReady;
  }

  return {
    async ping() {
      await pool.query("SELECT 1");
    },

    async insertFile(input) {
      await ensureTable();
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtext('fileshare:upload'))",
        );
        const stats = await client.query<{ bytes: string }>(
          "SELECT COALESCE(SUM(size), 0)::bigint AS bytes FROM files",
        );
        const used = toNumber(stats.rows[0]?.bytes);
        if (used + input.data.length > options.capBytes) {
          throw new StorageFullError();
        }
        const inserted = await client.query<{ code: string }>(
          `INSERT INTO files (id, code, filename, mime, size, data)
           VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING code`,
          [
            randomUUID(),
            input.code,
            input.filename,
            input.mime,
            input.data.length,
            input.data,
          ],
        );
        await client.query("COMMIT");
        return inserted.rows[0].code;
      } catch (err) {
        await client.query("ROLLBACK").catch(() => undefined);
        if (isDuplicateCodeError(err)) {
          throw new DuplicateCodeError();
        }
        throw err;
      } finally {
        client.release();
      }
    },

    async listFiles() {
      await ensureTable();
      const result = await pool.query<{
        code: string;
        filename: string;
        mime: string;
        size: string;
        downloads: string;
        created_at: Date | string;
      }>(
        `SELECT code, filename, mime, size::bigint AS size,
                downloads::bigint AS downloads, created_at
         FROM files
         ORDER BY created_at DESC`,
      );
      return result.rows.map((row) => ({
        code: row.code,
        filename: row.filename,
        mime: row.mime,
        size: toNumber(row.size),
        downloads: toNumber(row.downloads),
        created_at:
          row.created_at instanceof Date
            ? row.created_at.toISOString()
            : row.created_at,
      }));
    },

    async stats() {
      await ensureTable();
      const result = await pool.query<{ files: string; bytes: string }>(
        `SELECT COUNT(*)::bigint AS files,
                COALESCE(SUM(size), 0)::bigint AS bytes
         FROM files`,
      );
      return {
        files: toNumber(result.rows[0]?.files),
        bytes: toNumber(result.rows[0]?.bytes),
        cap: options.capBytes,
      };
    },

    async download(code) {
      await ensureTable();
      const result = await pool.query<{
        filename: string;
        mime: string;
        size: string;
        data: Buffer;
      }>(
        `UPDATE files SET downloads = downloads + 1
         WHERE code = $1
         RETURNING filename, mime, size::bigint AS size, data`,
        [code],
      );
      const row = result.rows[0];
      if (!row) return null;
      return {
        filename: row.filename,
        mime: row.mime,
        size: toNumber(row.size),
        data: row.data,
      };
    },

    async peek(code) {
      await ensureTable();
      const result = await pool.query<{
        filename: string;
        mime: string;
        size: string;
      }>(
        `SELECT filename, mime, size::bigint AS size
         FROM files
         WHERE code = $1`,
        [code],
      );
      const row = result.rows[0];
      if (!row) return null;
      return {
        filename: row.filename,
        mime: row.mime,
        size: toNumber(row.size),
      };
    },

    async deleteFile(code) {
      await ensureTable();
      const result = await pool.query<{ code: string }>(
        "DELETE FROM files WHERE code = $1 RETURNING code",
        [code],
      );
      return result.rows.length > 0;
    },

    async close() {
      await pool.end();
    },
  };
}
