package events

import (
	"encoding/json"
	"fmt"
	"net/url"
	"strings"

	"github.com/xingyu/engine/internal/domain"
)

// IsFeishuBotWebhook detects Feishu or Lark bot endpoints.
// These endpoints require bot text messages rather than event envelopes.
func IsFeishuBotWebhook(targetURL string) bool {
	u, err := url.Parse(strings.TrimSpace(targetURL))
	if err != nil || u.Scheme != "https" {
		return false
	}
	host := strings.ToLower(u.Hostname())
	if host != "open.feishu.cn" && host != "open.larksuite.com" {
		return false
	}
	return strings.HasPrefix(u.Path, "/open-apis/bot/v2/hook/")
}

// formatWebhookBody selects the payload format for this destination.
// Other endpoints receive the original event envelope.
func formatWebhookBody(targetURL string, env domain.EventEnvelope) ([]byte, error) {
	if IsFeishuBotWebhook(targetURL) {
		return json.Marshal(map[string]any{
			"msg_type": "text",
			"content": map[string]string{
				"text": FormatFeishuWebhookText(env),
			},
		})
	}
	return json.Marshal(env)
}

// FormatFeishuWebhookText renders a readable event notification.
func FormatFeishuWebhookText(env domain.EventEnvelope) string {
	p := env.Payload
	getStr := func(k string) string {
		if p == nil {
			return ""
		}
		if v, ok := p[k].(string); ok {
			return strings.TrimSpace(v)
		}
		return ""
	}
	room := getStr("room")
	if env.EventType == "war_room.status" {
		st := getStr("room_status")
		by := getStr("closed_by")
		reason := getStr("reason")
		line := fmt.Sprintf("[XINGYU] Room %s changed to %s (by %s)", room, st, by)
		if reason != "" {
			line += "\nReason: " + reason
		}
		return line
	}
	fromA := getStr("from_agent")
	kind := getStr("kind")
	msgID := getStr("message_id")
	body := getStr("body_preview")
	if body == "" {
		body = getStr("body")
	}
	toLabel := formatRecipientsLabel(p)
	header := fmt.Sprintf("[XINGYU] [%s] #%s %s", env.EventType, room, fromA)
	if toLabel != "" {
		header += " -> " + toLabel
	}
	if kind != "" {
		header += " (" + kind + ")"
	}
	var b strings.Builder
	b.WriteString(header)
	if body != "" {
		runes := []rune(body)
		if len(runes) > 360 {
			body = string(runes[:360]) + "…"
		}
		b.WriteString("\n")
		b.WriteString(body)
	}
	if msgID != "" {
		b.WriteString("\nid: ")
		b.WriteString(msgID)
	}
	return b.String()
}

func formatRecipientsLabel(p map[string]any) string {
	if p == nil {
		return ""
	}
	if bc, ok := p["broadcast"].(bool); ok && bc {
		return "@all"
	}
	var list []string
	if arr, ok := p["to_agents"].([]any); ok {
		for _, item := range arr {
			if s, ok := item.(string); ok && strings.TrimSpace(s) != "" {
				list = append(list, "@"+strings.TrimSpace(s))
			}
		}
	} else if arr, ok := p["to_agents"].([]string); ok {
		for _, s := range arr {
			if strings.TrimSpace(s) != "" {
				list = append(list, "@"+strings.TrimSpace(s))
			}
		}
	}
	if len(list) == 0 {
		if single, ok := p["to_agent"].(string); ok && strings.TrimSpace(single) != "" {
			return "@" + strings.TrimSpace(single)
		}
		return ""
	}
	return strings.Join(list, " ")
}
