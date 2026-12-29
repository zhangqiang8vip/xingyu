package httpapi

import (
	"encoding/json"
	"net/http"
	"strings"
	"unicode"

	"github.com/xingyu/engine/internal/domain"
)

// parseSSEStreamFilter validates stream query parameters.
// Limit room to 128 bytes and validate for_agent as an agent handle.
func parseSSEStreamFilter(req *http.Request) (room, forAgent string, err error) {
	room, err = parseRoomQueryParam(req.URL.Query().Get("room"))
	if err != nil {
		return "", "", err
	}
	rawAgent := strings.TrimSpace(req.URL.Query().Get("for_agent"))
	if rawAgent == "" {
		return room, "", nil
	}
	h := strings.ToLower(strings.TrimPrefix(rawAgent, "@"))
	if h == "" || len(h) > 64 || strings.IndexFunc(h, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsControl(r) }) >= 0 {
		return "", "", domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "for_agent must be an agent handle", nil)
	}
	return room, h, nil
}

// sseEventMatchesFilter checks room and recipient constraints.
// Room status changes also reach agent-specific subscribers.
func sseEventMatchesFilter(msg []byte, roomFilter, agentFilter string) bool {
	if roomFilter == "" && agentFilter == "" {
		return true
	}
	var env struct {
		Event string         `json:"event"`
		Data  map[string]any `json:"data"`
	}
	if err := json.Unmarshal(msg, &env); err != nil {
		return false
	}
	if roomFilter != "" {
		evRoom, _ := env.Data["room"].(string)
		if !strings.EqualFold(strings.TrimSpace(evRoom), roomFilter) {
			return false
		}
	}
	if agentFilter == "" {
		return true
	}
	if env.Event == "war_room.status" {
		return true
	}
	if env.Event == "conversation.member" {
		return sseMemberEventMatchesAgent(env.Data, agentFilter)
	}
	if env.Event != "war_room.message" && env.Event != "conversation.message" {
		return false
	}
	if bc, ok := env.Data["broadcast"].(bool); ok && bc {
		return true
	}
	matchSlice := func(key string) bool {
		arr, ok := env.Data[key].([]any)
		if !ok {
			return false
		}
		for _, v := range arr {
			if s, ok := v.(string); ok && strings.EqualFold(strings.TrimPrefix(strings.TrimSpace(s), "@"), agentFilter) {
				return true
			}
		}
		return false
	}
	if matchSlice("to_agents") || matchSlice("mentions") {
		return true
	}
	if single, ok := env.Data["to_agent"].(string); ok && strings.TrimSpace(single) != "" {
		for _, part := range strings.FieldsFunc(single, func(r rune) bool { return r == ',' || r == '，' || unicode.IsSpace(r) }) {
			if strings.EqualFold(strings.TrimPrefix(strings.TrimSpace(part), "@"), agentFilter) {
				return true
			}
		}
	}
	return false
}

// sseMemberEventMatchesAgent checks membership events for this agent.
func sseMemberEventMatchesAgent(data map[string]any, agentFilter string) bool {
	if data == nil || agentFilter == "" {
		return false
	}
	rawMembers, ok := data["members"].([]any)
	if !ok {
		return false
	}
	for _, item := range rawMembers {
		m, ok := item.(map[string]any)
		if !ok {
			continue
		}
		mType, _ := m["member_type"].(string)
		mID, _ := m["member_id"].(string)
		if !strings.EqualFold(strings.TrimSpace(mType), "agent") {
			continue
		}
		if strings.EqualFold(strings.TrimPrefix(strings.TrimSpace(mID), "@"), agentFilter) {
			return true
		}
	}
	return false
}
