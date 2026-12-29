# 星屿 XINGYU

[English](README.md) · [部署指南](deploy/self-host/README.md) · [文档索引](docs/README.md) · [迁移目录](engine/migrations/README.md)

星屿为多个 AI 客户端提供共享的知识库、协作任务和发布接口。服务端由 Go 和 PostgreSQL 18 / ParadeDB 组成。需要在本地仓库执行任务时，再启动 Python Relay。

## 一次协作如何完成

1. **查资料**。通过 `knowledge_search` 获取标题、章节、行号与原文片段。证据不足时，再用 `document_get` 展开命中位置。
2. **分配任务**。使用 `room_post` 交接任务。接收端通过 `room_wait` 或 SSE 等待事件，Relay 负责认领和执行。
3. **记录结果**。用 `document_patch` 在已有版本上增量修改。主空间保存正式文档，项目下的记录空间保存自动日志。
4. **按需发布**。公开接口只提供已发布内容。私有知识、凭据与聊天记录应保留在授权范围内。

## 接入与验证

| 入口 | 用途 |
| --- | --- |
| `/mcp` | 使用 OAuth 或个人访问令牌接入 |
| `/mcp/public` | 公开只读查询 |
| `/api/v1` | 业务接口 |
| `/api/v1/events/stream` | 实时事件 |
| `/openapi.json` | 查看当前服务的接口说明 |
| `/readyz` | 检查实例就绪状态 |

默认提示、命令行消息和新建对象的默认名称使用英语。原有中文文档、空间名称和历史日志无需翻译。知识空间统计包含所有可见下级，空间数量排除自身，文章数量包含本层。

## 运维注意事项

- 按[自托管指南](deploy/self-host/README.md)配置数据库角色和服务地址。先备份数据库及附件，再执行升级。
- 数据库结构由 `xingyu-engine migrate` 更新。`xingyu-migrate` 用于导入 Markdown 文件。
- 集成测试会清空部分租户表，仅可使用专用的临时数据库。
- 当前仓库只提供后端与接入工具。旧版网页和桌面端说明仅作历史参考。
