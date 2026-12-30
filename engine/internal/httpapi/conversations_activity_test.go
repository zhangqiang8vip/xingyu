package httpapi

import (
	"slices"
	"testing"

	"github.com/google/uuid"
)

func TestApplyConversationActivity(t *testing.T) {
	c1 := uuid.New()
	c2 := uuid.New()
	cOther := uuid.New()
	list := []conversationRow{
		{ID: c1, Kind: "group"},
		{ID: c2, Kind: "group"},
	}
	index := map[uuid.UUID]int{c1: 0, c2: 1}
	rows := []conversationActivityRow{
		{ConversationID: c1, Kind: "dispatch", Status: "claimed", FromAgent: "human", ToAgents: []string{"@Claude", "codex"}},
		{ConversationID: c1, Kind: "handoff", Status: "open", FromAgent: "claude", ToAgent: "codex, agy"},
		{ConversationID: c1, Kind: "question", Status: "open", FromAgent: "Gemini"},
		{ConversationID: c1, Kind: "question", Status: "open", FromAgent: "human"},
		{ConversationID: c1, Kind: "dispatch", Status: "open", FromAgent: "human"},
		{ConversationID: c2, Kind: "dispatch", Status: "done", FromAgent: "human", ToAgents: []string{"claude"}},
		{ConversationID: cOther, Kind: "dispatch", Status: "claimed", FromAgent: "human", ToAgents: []string{"qwen"}},
	}

	applyConversationActivity(list, index, rows)

	if want := []string{"claude", "codex"}; !slices.Equal(list[0].WorkingAgents, want) {
		t.Fatalf("working = %v, want %v", list[0].WorkingAgents, want)
	}
	if want := []string{"agy"}; !slices.Equal(list[0].QueuedAgents, want) {
		t.Fatalf("queued = %v, want %v", list[0].QueuedAgents, want)
	}
	if want := []string{"gemini"}; !slices.Equal(list[0].WaitingAgents, want) {
		t.Fatalf("waiting = %v, want %v", list[0].WaitingAgents, want)
	}
	if len(list[1].WorkingAgents) != 0 || len(list[1].QueuedAgents) != 0 || len(list[1].WaitingAgents) != 0 {
		t.Fatalf("expected c2 idle, got working=%v queued=%v waiting=%v", list[1].WorkingAgents, list[1].QueuedAgents, list[1].WaitingAgents)
	}
}

func TestDefaultForkTitle(t *testing.T) {
	if got := defaultForkTitle("  Release prep  ", "group"); got != "Release prep (fork)" {
		t.Fatalf("got %q", got)
	}
	if got := defaultForkTitle("Release prep (fork)", "group"); got != "Release prep (fork)" {
		t.Fatalf("should not double-suffix, got %q", got)
	}
	if got := defaultForkTitle("", "dm"); got != "Direct (fork)" {
		t.Fatalf("got %q", got)
	}
	if got := defaultForkTitle("", "group"); got != "Thread (fork)" {
		t.Fatalf("got %q", got)
	}
}
