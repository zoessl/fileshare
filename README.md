# 文件快传

上传文件，得到一个分享链接，发给别人就能下载。文件内容存在 Postgres 数据库的 `BYTEA` 字段里。

## 能做什么

- 上传文件，自动生成 6 位分享码
- 打开 `https://你的域名/f/分享码` 就能下载原文件，下载次数会 +1
- 首页能看到全部文件：名字、大小、上传时间、下载次数、分享链接，还能复制链接、删除文件
- 顶部显示已用存储 / 总容量
- `/healthz` 给平台探活，`/readyz` 检查数据库连接

## 普通站点部署

需要一个 Postgres 数据库，并设置连接串：

```bash
DATABASE_URL=postgres://user:password@host:5432/database
```

Node 站点：

```bash
npm install
npm run build
npm start
```

Bun 站点：

```bash
bun install
bun run build
bun dist/node.mjs
```

Docker：

```bash
docker build -t fileshare .
docker run --rm -p 3000:3000 -e DATABASE_URL=postgres://user:password@host:5432/database fileshare
```

常用环境变量：

- `PORT`：监听端口，默认 `3000`
- `HOST`：监听地址，默认 `0.0.0.0`
- `DATABASE_URL`：Postgres 连接串，也兼容 `POSTGRES_URL`、`PGURL`
- `MAX_FILE_SIZE`：单个文件上限字节数，默认 `10485760`（10MB）
- `STORAGE_CAP_BYTES`：总容量上限字节数，默认 `2147483648`（2GB）
- `ADMIN_TOKEN`：设置后，上传、文件列表、删除需要管理令牌；下载链接仍公开
- `PGPOOL_MAX`：Postgres 连接池大小，默认 `5`
- `MAX_CONCURRENT_UPLOADS`：同时上传上限，默认 `2`

## Prisma Compute 部署

```bash
bun install
bun run build:prisma
npx prisma deploy
```

第一次部署会在 `us-east-1` 创建同名项目，部署完成后命令行会打印公开地址。

本地跑 Prisma 版本：

```bash
npx prisma dev
```

Prisma 免费档限制：

- Compute：每月 1M 请求、360 GB-hours 内存、4 vCPU-hours、10GB 出站流量，超了不扣钱，到量就停
- 数据库：每月 200k 操作、2GB 存储、50 个数据库，**没有备份**
- 因为免费档的对象存储是否包含还没核实，文件内容直接存在 Postgres 的 `BYTEA` 字段里，所以总容量就是 2GB，不适合传大文件

## 技术说明

- `src/app.ts` 是与平台无关的请求处理层
- `src/db.ts` 用 `pg` 连接 Postgres，服务访问数据库时自动建表
- `src/node.ts` 是普通 Node/Bun 站点入口，读取 `DATABASE_URL`、`PORT`、`HOST`
- `src/server.ts` 是 Prisma Compute 入口，数据库连接串优先读环境变量，没有时再读 Composer 注入的 `db.url`
- 表 `files`：id、code（6 位分享码，唯一）、filename、mime、size、data（BYTEA）、downloads、created_at
