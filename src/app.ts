import { timingSafeEqual } from "node:crypto";
import {
  DuplicateCodeError,
  StorageFullError,
  type Db,
} from "./db.ts";

export interface AppOptions {
  db: Db | null;
  maxFileSize?: number;
  adminToken?: string;
  maxConcurrentUploads?: number;
}

class DatabaseNotConfiguredError extends Error {
  constructor() {
    super("数据库未连接");
    this.name = "DatabaseNotConfiguredError";
  }
}

const DEFAULT_MAX_FILE_SIZE = 10 * 1024 * 1024;
const CODE_CHARS = "abcdefghijklmnopqrstuvwxyz0123456789";

function randomCode(): string {
  const bytes = new Uint8Array(6);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => CODE_CHARS[b % CODE_CHARS.length]).join("");
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

function errorPage(title: string, message: string, status = 404): Response {
  return new Response(
    `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><style>body{font-family:system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;max-width:560px;margin:15vh auto 0;padding:0 20px;color:#333;text-align:center}h1{font-size:22px}a{color:#2563eb}</style></head><body><h1>${title}</h1><p>${message}</p><p><a href="/">回文件快传首页</a></p></body></html>`,
    { status, headers: { "Content-Type": "text/html; charset=utf-8" } },
  );
}

function contentDisposition(filename: string): string {
  const ascii =
    filename.replace(/[^\x20-\x7E]/g, "_").replace(/["\\]/g, "_") || "download";
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

function formatLimit(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) {
    const value = bytes / 1024 / 1024 / 1024;
    return `${Number.isInteger(value) ? value : value.toFixed(2)}GB`;
  }
  if (bytes >= 1024 * 1024) {
    const value = bytes / 1024 / 1024;
    return `${Number.isInteger(value) ? value : value.toFixed(2)}MB`;
  }
  if (bytes >= 1024) {
    const value = bytes / 1024;
    return `${Number.isInteger(value) ? value : value.toFixed(1)}KB`;
  }
  return `${bytes}B`;
}

function tokenMatches(actual: string | null, expected: string): boolean {
  if (!actual) return false;
  const actualBuffer = Buffer.from(actual);
  const expectedBuffer = Buffer.from(expected);
  return (
    actualBuffer.length === expectedBuffer.length &&
    timingSafeEqual(actualBuffer, expectedBuffer)
  );
}

function isFile(value: FormDataEntryValue | null): value is File {
  return (
    value !== null &&
    typeof value !== "string" &&
    typeof (value as File).arrayBuffer === "function" &&
    typeof (value as File).size === "number"
  );
}

const HOME_PAGE_TEMPLATE = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>文件快传</title>
<style>
  * { box-sizing: border-box; }
  body { font-family: system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif; max-width: 760px; margin: 0 auto; padding: 24px 16px 64px; color: #1f2937; background: #f9fafb; }
  h1 { font-size: 26px; margin: 0 0 4px; }
  .sub { color: #6b7280; font-size: 14px; margin: 0 0 20px; }
  .storage { background: #fff; border: 1px solid #e5e7eb; border-radius: 10px; padding: 12px 16px; margin-bottom: 16px; font-size: 14px; }
  .bar { height: 8px; background: #e5e7eb; border-radius: 4px; margin-top: 8px; overflow: hidden; }
  .bar > div { height: 100%; background: #2563eb; width: 0; }
  .drop { border: 2px dashed #93c5fd; border-radius: 12px; background: #eff6ff; padding: 36px 16px; text-align: center; cursor: pointer; margin-bottom: 8px; }
  .drop.over { border-color: #2563eb; background: #dbeafe; }
  .drop p { margin: 4px 0; }
  .drop .big { font-size: 17px; font-weight: 600; }
  .drop .small { color: #6b7280; font-size: 13px; }
  #msg { min-height: 20px; font-size: 14px; margin: 0 0 16px; color: #dc2626; }
  #msg.ok { color: #15803d; }
  .file { background: #fff; border: 1px solid #e5e7eb; border-radius: 10px; padding: 12px 16px; margin-bottom: 10px; }
  .file .name { font-weight: 600; word-break: break-all; }
  .file .meta { color: #6b7280; font-size: 13px; margin: 4px 0 8px; }
  .file .link { font-size: 13px; color: #2563eb; word-break: break-all; }
  .file .actions { margin-top: 8px; }
  button { border: 1px solid #d1d5db; background: #fff; border-radius: 6px; padding: 5px 12px; font-size: 13px; cursor: pointer; margin-right: 6px; }
  button:hover { background: #f3f4f6; }
  button.danger { color: #dc2626; border-color: #fecaca; }
  .empty { color: #9ca3af; text-align: center; padding: 24px 0; font-size: 14px; }
  .foot { color: #9ca3af; font-size: 12px; margin-top: 24px; text-align: center; }
</style>
</head>
<body>
<h1>📁 文件快传</h1>
<p class="sub">上传文件，得到一个分享链接，发给别人就能下载。单个文件不超过 __MAX_FILE_LABEL__。</p>

<div class="storage">
  <span id="storageText">正在读取存储用量…</span>
  <div class="bar"><div id="storageBar"></div></div>
</div>

<div class="drop" id="drop">
  <p class="big">把文件拖到这里，或者点一下选择文件</p>
  <p class="small">单个文件不超过 __MAX_FILE_LABEL__</p>
  <input type="file" id="picker" hidden>
</div>
<p id="msg"></p>

<div id="list"><p class="empty">正在加载文件列表…</p></div>

<p class="foot">文件存在 Postgres 数据库里 · 分享链接打开即可下载</p>

<script>
const $ = (id) => document.getElementById(id);
const drop = $("drop"), picker = $("picker"), msg = $("msg"), list = $("list");
const MAX_FILE_SIZE = __MAX_FILE_SIZE__;

function fmtSize(n) {
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
  if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(2) + " MB";
  return (n / 1024 / 1024 / 1024).toFixed(2) + " GB";
}
function fmtTime(iso) {
  return new Date(iso).toLocaleString("zh-CN", { hour12: false });
}
function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function showMsg(text, ok) {
  msg.textContent = text;
  msg.className = ok ? "ok" : "";
}
function storedToken() {
  try { return localStorage.getItem("fileshare_admin_token") || ""; } catch { return ""; }
}
function saveToken(token) {
  try { localStorage.setItem("fileshare_admin_token", token); } catch {}
}
async function apiFetch(path, options) {
  const opts = options || {};
  const headers = new Headers(opts.headers || {});
  const token = storedToken();
  if (token) headers.set("Authorization", "Bearer " + token);
  let r = await fetch(path, { ...opts, headers });
  if (r.status === 401) {
    const input = prompt("请输入管理令牌");
    if (input) {
      saveToken(input);
      headers.set("Authorization", "Bearer " + input);
      r = await fetch(path, { ...opts, headers });
    }
  }
  return r;
}

async function loadStats() {
  try {
    const r = await fetch("/api/stats");
    if (!r.ok) throw new Error();
    const s = await r.json();
    $("storageText").textContent = "已用 " + fmtSize(s.bytes) + " / " + fmtSize(s.cap) + "（共 " + s.files + " 个文件）";
    $("storageBar").style.width = Math.min(100, (s.bytes / s.cap) * 100) + "%";
  } catch {
    $("storageText").textContent = "存储用量暂时读不到";
  }
}

async function loadFiles() {
  try {
    const r = await apiFetch("/api/files");
    if (!r.ok) throw new Error();
    const files = await r.json();
    if (files.length === 0) {
      list.innerHTML = '<p class="empty">还没有上传过文件，传一个试试吧。</p>';
      return;
    }
    list.innerHTML = files.map((f) => {
      const url = location.origin + "/f/" + f.code;
      return '<div class="file" data-code="' + esc(f.code) + '">' +
        '<div class="name">' + esc(f.filename) + '</div>' +
        '<div class="meta">' + fmtSize(f.size) + " · " + fmtTime(f.created_at) + " · 已下载 " + f.downloads + " 次</div>" +
        '<div class="link">' + esc(url) + '</div>' +
        '<div class="actions">' +
          '<button data-act="copy" data-url="' + esc(url) + '">复制链接</button>' +
          '<button data-act="open" data-url="' + esc(url) + '">打开下载</button>' +
          '<button class="danger" data-act="del" data-code="' + esc(f.code) + '" data-name="' + esc(f.filename) + '">删除</button>' +
        "</div></div>";
    }).join("");
  } catch {
    list.innerHTML = '<p class="empty">文件列表暂时读不到，请刷新页面重试。</p>';
  }
}

async function uploadFile(file) {
  if (file.size > MAX_FILE_SIZE) {
    showMsg("文件不能超过 " + fmtSize(MAX_FILE_SIZE));
    return;
  }
  showMsg("正在上传 " + file.name + "…", true);
  const form = new FormData();
  form.append("file", file);
  try {
    const r = await apiFetch("/api/upload", { method: "POST", body: form });
    const data = await r.json();
    if (!r.ok) {
      showMsg(data.error || "上传失败，请重试");
      return;
    }
    showMsg("上传成功！分享链接：" + data.url, true);
    loadFiles();
    loadStats();
  } catch {
    showMsg("上传失败，网络可能有问题，请重试");
  }
}

drop.addEventListener("click", () => picker.click());
picker.addEventListener("change", () => {
  if (picker.files[0]) uploadFile(picker.files[0]);
  picker.value = "";
});
["dragenter", "dragover"].forEach((ev) => drop.addEventListener(ev, (e) => {
  e.preventDefault();
  drop.classList.add("over");
}));
["dragleave", "drop"].forEach((ev) => drop.addEventListener(ev, (e) => {
  e.preventDefault();
  drop.classList.remove("over");
}));
drop.addEventListener("drop", (e) => {
  const f = e.dataTransfer.files[0];
  if (f) uploadFile(f);
});

list.addEventListener("click", async (e) => {
  const btn = e.target.closest("button");
  if (!btn) return;
  const act = btn.dataset.act;
  if (act === "copy") {
    try {
      await navigator.clipboard.writeText(btn.dataset.url);
      showMsg("链接已复制", true);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = btn.dataset.url;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
      showMsg("链接已复制", true);
    }
  } else if (act === "open") {
    window.open(btn.dataset.url, "_blank");
  } else if (act === "del") {
    if (!confirm("确定删除「" + btn.dataset.name + "」吗？删除后别人就打不开这个分享链接了。")) return;
    const r = await apiFetch("/api/files/" + encodeURIComponent(btn.dataset.code), { method: "DELETE" });
    if (r.ok) {
      showMsg("已删除", true);
      loadFiles();
      loadStats();
    } else {
      showMsg("删除失败，请重试");
    }
  }
});

loadStats();
loadFiles();
</script>
</body>
</html>`;

function homePage(maxFileSize: number): string {
  return HOME_PAGE_TEMPLATE.replaceAll(
    "__MAX_FILE_SIZE__",
    String(maxFileSize),
  ).replaceAll("__MAX_FILE_LABEL__", formatLimit(maxFileSize));
}

export function createHandler(options: AppOptions) {
  const maxFileSize = options.maxFileSize ?? DEFAULT_MAX_FILE_SIZE;
  const maxConcurrentUploads = options.maxConcurrentUploads ?? 2;
  let activeUploads = 0;

  function requireDb(): Db {
    if (!options.db) throw new DatabaseNotConfiguredError();
    return options.db;
  }

  function requireAdmin(req: Request): Response | null {
    if (!options.adminToken) return null;
    const authorization = req.headers.get("authorization");
    const bearer = authorization?.startsWith("Bearer ")
      ? authorization.slice("Bearer ".length)
      : null;
    const token = bearer ?? req.headers.get("x-admin-token");
    if (tokenMatches(token, options.adminToken)) return null;
    return json({ error: "需要管理令牌" }, 401);
  }

  async function handleUpload(req: Request): Promise<Response> {
    const unauthorized = requireAdmin(req);
    if (unauthorized) return unauthorized;
    if (activeUploads >= maxConcurrentUploads) {
      return json({ error: "正在上传的文件太多，请稍后再试" }, 429);
    }
    const contentLength = Number(req.headers.get("content-length"));
    if (
      Number.isFinite(contentLength) &&
      contentLength > maxFileSize + 1024 * 1024
    ) {
      return json({ error: `文件不能超过 ${formatLimit(maxFileSize)}` }, 413);
    }

    activeUploads += 1;
    try {
      let form: FormData;
      try {
        form = await req.formData();
      } catch {
        return json({ error: "上传内容不对，请重新选择文件" }, 400);
      }
      const file = form.get("file");
      if (!isFile(file)) {
        return json({ error: "没有收到文件，请重新选择" }, 400);
      }
      if (file.size === 0) {
        return json({ error: "不能上传空文件" }, 400);
      }
      if (file.size > maxFileSize) {
        return json(
          { error: `文件不能超过 ${formatLimit(maxFileSize)}` },
          413,
        );
      }
      const db = requireDb();
      const buffer = Buffer.from(await file.arrayBuffer());
      const filename = file.name || "未命名文件";
      const mime = file.type || "application/octet-stream";
      for (let attempt = 0; attempt < 5; attempt++) {
        const code = randomCode();
        try {
          const savedCode = await db.insertFile({
            code,
            filename,
            mime,
            data: buffer,
          });
          const url = new URL(`/f/${savedCode}`, req.url).toString();
          return json({ code: savedCode, url });
        } catch (err) {
          if (err instanceof DuplicateCodeError) continue;
          if (err instanceof StorageFullError) {
            return json({ error: "存储已满，请先删除旧文件" }, 413);
          }
          throw err;
        }
      }
      return json({ error: "生成分享码失败，请重试" }, 500);
    } finally {
      activeUploads -= 1;
    }
  }

  async function handleDownload(
    code: string,
    headOnly: boolean,
  ): Promise<Response> {
    const db = requireDb();
    if (headOnly) {
      const meta = await db.peek(code);
      if (!meta) {
        return errorPage(
          "文件不存在",
          "这个分享链接对应的文件不存在，或者已经被删除了。",
        );
      }
      return new Response(null, {
        headers: {
          "Content-Type": meta.mime,
          "Content-Disposition": contentDisposition(meta.filename),
          "Content-Length": String(meta.size),
        },
      });
    }
    const file = await db.download(code);
    if (!file) {
      return errorPage(
        "文件不存在",
        "这个分享链接对应的文件不存在，或者已经被删除了。",
      );
    }
    return new Response(new Uint8Array(file.data), {
      headers: {
        "Content-Type": file.mime,
        "Content-Disposition": contentDisposition(file.filename),
        "Content-Length": String(file.size),
      },
    });
  }

  return async function handleRequest(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;
    try {
      if (req.method === "GET" && path === "/healthz") {
        return json({ ok: true });
      }
      if (req.method === "GET" && path === "/readyz") {
        const db = requireDb();
        await db.ping();
        return json({ ok: true });
      }
      if (req.method === "GET" && path === "/") {
        return new Response(homePage(maxFileSize), {
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      }
      if (req.method === "POST" && path === "/api/upload") {
        return await handleUpload(req);
      }
      if (req.method === "GET" && path === "/api/files") {
        const unauthorized = requireAdmin(req);
        if (unauthorized) return unauthorized;
        return json(await requireDb().listFiles());
      }
      if (req.method === "GET" && path === "/api/stats") {
        return json(await requireDb().stats());
      }
      if (
        (req.method === "GET" || req.method === "HEAD") &&
        path.startsWith("/f/")
      ) {
        const code = decodeURIComponent(path.slice(3));
        if (!code || code.includes("/")) {
          return errorPage(
            "链接不对",
            "这个分享链接的格式不对，请检查链接是否完整。",
          );
        }
        return await handleDownload(code, req.method === "HEAD");
      }
      if (req.method === "DELETE" && path.startsWith("/api/files/")) {
        const unauthorized = requireAdmin(req);
        if (unauthorized) return unauthorized;
        const code = decodeURIComponent(path.slice("/api/files/".length));
        if (!code || code.includes("/")) {
          return json({ error: "链接不对" }, 400);
        }
        const deleted = await requireDb().deleteFile(code);
        if (!deleted) {
          return json({ error: "文件不存在或已被删除" }, 404);
        }
        return json({ ok: true });
      }
      return json({ error: "找不到这个地址" }, 404);
    } catch (err) {
      if (err instanceof DatabaseNotConfiguredError) {
        console.error("[文件快传] 数据库未连接");
        if (path.startsWith("/f/")) {
          return errorPage("数据库未连接", "数据库暂时连不上，请稍后再试。", 503);
        }
        return json({ error: "数据库未连接，请稍后再试" }, 503);
      }
      console.error("[文件快传]", err);
      if (path.startsWith("/f/")) {
        return errorPage("服务器出错", "服务器开小差了，请稍后再试。", 500);
      }
      return json({ error: "服务器出错，请稍后再试" }, 500);
    }
  };
}
