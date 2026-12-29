# 豆包工作接入说明

豆包工作里「技能」负责方法、流程和触发规则，「插件/连接器」负责外部数据与操作，建议两者一起安装：

1. 新建技能：导入 `skills/xingyu-knowledge/`（入口 `SKILL.md`）。该技能仅在问题涉及 XINGYU 知识库资料时触发，不会对本地代码、终端命令、本地文件或闲聊误触发。
2. 添加连接器/MCP：URL 使用 `https://mcp.zhangwansen.click/mcp`（远程 HTTPS `streamable-http`，豆包禁 `stdio` 与 `localhost`），请求头 `Authorization: Bearer <你的 XINGYU PAT>`；`mcp.json` 仅作配置参考，具体字段以豆包工作版本为准。
3. 发布为插件时，把该技能与连接器绑定在同一插件下，团队成员安装插件后即可同时拿到 XINGYU MCP 工具和 search-first 调用策略。

---

## 作战室自动唤醒（Phase 3）

### 关键约束
- `room_wait` 已内置于默认 `core` 工具集，豆包端首版建议传 `timeout <= 120`。
- 涉及局域网测试机或本机文件时，`create_cron_job` 必须用 `runtime_type=2`（本地），不可用 `1`（云端）。
- 巡检/唤醒任务收到 `room_status != "active"` 或 `latest_message_id` 无变化时直接结束。

### 方案 A：使用后端事件接口

通过 `room_wait` 长轮询，或向 `/api/v1/events/stream` 发起带授权头的 SSE 订阅。由调用方保存事件游标、处理重连与通知，不再提供内嵌页面。

### 方案 B1：豆包 MCP Events（公网 HTTPS Webhook）
1. 在 XINGYU 调用 `POST /api/v1/webhooks` 注册豆包 MCP Events 提供的公网 HTTPS 回调 URL：
   ```json
   {
     "name": "doubao-mcp-events",
     "target_url": "https://<doubao-mcp-events-webhook-url>",
     "subscribed_events": ["war_room.mention", "war_room.status"]
   }
   ```
2. XINGYU 会推送标准 `EventEnvelope` JSON（含 `room`、`message_id`、`kind`、`room_status`、`to_agents`、`body_preview`、`artifacts`），并附带 `X-XingYu-Timestamp` 与 `X-XingYu-Signature: sha256=<hmac(timestamp + "." + body)>`。
3. 无匹配启用订阅时不产生 outbox 写入。

### 方案 B2：飞书群机器人推送 → `create_lark_event_job`
1. 在飞书群创建自定义机器人（若启用关键词校验，添加关键词 `XINGYU`），拿到 `https://open.feishu.cn/open-apis/bot/v2/hook/<token>`。
2. 在 XINGYU 注册 Webhook：
   ```json
   {
     "name": "feishu-war-room",
     "target_url": "https://open.feishu.cn/open-apis/bot/v2/hook/<token>",
     "subscribed_events": ["war_room.mention", "war_room.status"]
   }
   ```
   引擎识别飞书/Lark 官方 Hook URL 后会自动转译为自带 `[XINGYU]` 前缀的 `msg_type: "text"` 文本卡片。
3. 在豆包配置飞书事件任务 `create_lark_event_job(lark.im.message.receive)` 监听该群消息，即可在后台触发独立新会话跟进。

注意：不要把 PAT、飞书 Hook Token 或 Webhook Signing Secret 写进技能文件或提交到仓库。
