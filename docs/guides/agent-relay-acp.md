# Relay 接入本地 Agent

Web 和桌面端共用服务端会话、任务和审批。Relay 在项目所在机器运行。只给可信的本地程序配置适配器，子进程会继承项目目录、Relay 身份和 XINGYU_PAT。

## 选择接入方式

已有的 13 个内置 CLI 继续走各自的原生命令，保留各家的参数、会话和输出格式。自定义命令默认也走 CLI。支持 ACP stdio 的程序可以在 `~/.xingyu/agents.json` 添加独立名称。以下命令名和参数需要替换为实际程序的启动方式。

```json
{
  "local-agent": {
    "protocol": "acp",
    "cmd": ["my-agent", "acp"],
    "acp_backend": "auto"
  }
}
```

旧配置中的 `transport: "acp"` 仍有效。CLI 和 ACP 都支持 `env`、`model_args`、`effort_args` 和 `safe_args`。ACP 通过 `session/load` 恢复会话，通过 `session/prompt` 发送任务，无需命令行提示词、`resume_args` 或 `auto_args`。切换配置后重启 Relay。

## 安装与回退

在运行 Relay 的 Python 环境里，从仓库根目录执行 `python -m pip install "./engine/scripts[protocols]"` 可同时安装 ACP、MCP 和 SSE 依赖。只需 ACP 时仍可用 `python -m pip install "./engine/scripts[acp]"`。已有零依赖部署可以继续使用。桌面端支持用 `XINGYU_PYTHON` 指定这个环境的 Python 解释器。

| acp_backend | 行为 |
| --- | --- |
| auto | 优先使用兼容的 agent-client-protocol 1.1.x，缺失或不兼容时使用标准库 |
| sdk | 要求安装兼容 SDK，否则明确报错 |
| stdlib | 固定使用原有标准库客户端 |

选择发生在进程启动前。运行中的请求失败时不会切换后端重新执行。Relay 保留进程管理、会话登记、实时输出和审批。服务端批量和单条领任务均返回关联的 `conversation_id`。没有关联会话或任务时，权限请求取消。

## MCP 和事件流

Relay、初始化、上下文同步、知识写入和文件租约共用 `xingyu_protocol.py`。部署脚本时将该模块一起分发。安装协议依赖后，MCP SDK 校验工具参数和响应结构，HTTP 仍走原来的同步请求路径，保留认证、超时、追踪和重试策略。此客户端针对星屿的无状态工具接口，不负责连接需要初始化和会话协商的第三方 MCP 服务。

工具调用能读取 JSON 或 SSE 响应。流式响应按请求 ID 匹配，忽略通知和其他请求的结果。优先读取 `structuredContent`，兼容原有 JSON 文本。工具错误向上传递。文件租约必须收到 `leased: true` 才算成功。没有 `client_msg_id` 时，Relay 不会自动重试 `room_post` 和 `conversation_send`。

Python 端的 Relay 唤醒和 Claude US 状态监听共用 httpx-sse 解码器。无依赖环境使用兼容解析器。桌面端使用 eventsource-stream 解码后继续发送 `studio-sse` 事件。浏览器沿用原生 EventSource。

## 验证

在 `engine/scripts` 执行 `python -m unittest test_xingyu_acp test_xingyu_acp_relay test_xingyu_protocol`。未装 SDK 时会跳过 SDK 专项测试。用 `python -S -m unittest test_xingyu_protocol` 验证不加载站点包的路径。

跨端验收时，在同一会话派发两次需要审批的文件读取任务。第一次在 Web 允许一次，确认桌面端看到文件内容。第二次在桌面端拒绝，确认 Web 收到对应任务的新拒绝回执。检查这两次审批的 HTTP 响应和任务状态，避免把历史消息当成本轮结果。
