# Go 引擎生产部署与验证

适用于 ARM64 生产环境的 `xingyu-engine` 服务。

## 1. 生产环境速查

| 组件 | 位置 / 地址 |
| --- | --- |
| 生产主机 | `opc@161.153.118.138`（`/opt/xingyu`，无 git，部署靠上传二进制/镜像重建） |
| 容器 | `xingyu-engine`、`xingyu-paradedb`、`xingyu-embedding`、`xingyu-migrator`、`xingyu-caddy`、`xingyu-cloudflared` |
| 引擎 API | `https://mcp.zhangwansen.click/api/v1` |
| MCP | `https://mcp.zhangwansen.click/mcp?toolset=rooms` |
| SSE | `GET https://mcp.zhangwansen.click/api/v1/events/stream?access_token=<PAT>` |

## 2. 引擎发布步骤（无新迁移）

1. 在 `E:\ProjectMyNew\xingyu\engine` 交叉编译：
   `$env:GOOS='linux'; $env:GOARCH='arm64'; $env:CGO_ENABLED='0'; go build -o $env:TEMP\xingyu-engine ./cmd/xingyu-engine`
2. 上传到生产：`scp $env:TEMP\xingyu-engine opc@161.153.118.138:/opt/xingyu/xingyu-engine.new`
3. 远端（PowerShell 用 base64 包装 bash 脚本）：
   - `cp xingyu-engine xingyu-engine.bak-<tag>`
   - `mv xingyu-engine.new xingyu-engine && chmod +x xingyu-engine`
   - `docker compose --env-file .env.prod -f docker-compose.oracle.yml build engine migrator`
   - `docker compose --env-file .env.prod -f docker-compose.oracle.yml up -d --force-recreate engine`
4. 健康检查：`docker ps --filter name=xingyu-engine` 显示 `healthy`；`GET /api/v1/features`（带 admin PAT）返回六项 flag。

> 如带新迁移：先单独执行 `docker compose --env-file .env.prod -f docker-compose.oracle.yml run --rm migrator`，确认成功后**另起一次调用**执行 `up -d --force-recreate engine`（同一脚本里 run 后有时不会继续 up）。
> 所有新表迁移必须包含 RLS 策略与 `GRANT ... TO xingyu_app, xingyu_worker`，否则运行时 500。

## 3. 发布后验证清单

- [ ] `go test ./...` 全绿；涉及会话/附件改动运行对应 live 测试（需 `XINGYU_LIVE_DB_TEST=1` 与本地 `DATABASE_*_URL`）。
- [ ] `GET /api/v1/features` 返回六项 flag 符合预期。
- [ ] 生产 MCP `POST /mcp?toolset=rooms` `tools/list` 返回 `conversation_task`（`conv_tasks` 开启时）。
- [ ] SSE 连接建立并收到 `connected` 事件。
- [ ] 生产 `GET /api/v1/blobs/<随机uuid>` 未鉴权返回 401；已发布文章内图片仍可访问。

## 4. 回滚

- 引擎/迁移回滚详见 `docs/runbooks/2026-12-23-migration-rollback-drill.md`。
- 引擎二进制回滚：远端 `cp xingyu-engine.bak-<tag> xingyu-engine && chmod +x xingyu-engine`，重新 `build engine migrator` 与 `up -d --force-recreate engine`。
