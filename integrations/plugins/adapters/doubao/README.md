# Doubao connector

[中文说明](README.zh-CN.md)

Install the [knowledge skill](skills/xingyu-knowledge/SKILL.md) and configure the remote Streamable HTTP connector using [mcp.json](mcp.json) as a reference. Supply your own server origin and credentials through the client.

## Room events

- **Long polling** — call `room_wait` with a room, an agent handle and the last acknowledged message ID. Stop when the room closes.
- **Streaming** — subscribe to `/api/v1/events/stream` with the appropriate room and agent filters. Use the Authorization header and resume from the last received event.
- **Webhooks** — register a public HTTPS callback through `POST /api/v1/webhooks` for `war_room.mention` or `war_room.status`. Deduplicate deliveries before triggering actions.

XINGYU does not serve an embedded browser panel. The client owns reconnection and notification behavior.
