package httpapi

import (
	"context"
	"strings"
	"testing"

	"github.com/google/uuid"
)

func TestConversationMentionNotifyTargets(t *testing.T) {
	sender := uuid.New()
	a := uuid.New()
	b := uuid.New()
	got := conversationMentionNotifyTargets(sender, []string{
		a.String(),
		" " + a.String() + " ", // duplicate with whitespace
		sender.String(),        // sender never notifies self
		"not-a-uuid",
		"",
		b.String(),
		uuid.Nil.String(),
	}, false, nil)
	if len(got) != 2 {
		t.Fatalf("targets = %v, want [a b]", got)
	}
	if got[0] != a || got[1] != b {
		t.Fatalf("targets order = %v, want [%s %s]", got, a, b)
	}

	// @all notifies every active human member except the sender.
	got = conversationMentionNotifyTargets(sender, []string{a.String()}, true, []uuid.UUID{sender, a, b, a, uuid.Nil})
	if len(got) != 2 || got[0] != a || got[1] != b {
		t.Fatalf("mention-all targets = %v, want [a b]", got)
	}

	// Empty inputs produce an empty (non-nil) slice.
	got = conversationMentionNotifyTargets(uuid.Nil, nil, false, nil)
	if got == nil || len(got) != 0 {
		t.Fatalf("expected empty slice, got %v", got)
	}
}

func TestConversationMentionNotifyTargetsCap(t *testing.T) {
	ids := make([]uuid.UUID, conversationMentionNotifyMax+25)
	for i := range ids {
		ids[i] = uuid.New()
	}
	got := conversationMentionNotifyTargets(uuid.Nil, nil, true, ids)
	if len(got) != conversationMentionNotifyMax {
		t.Fatalf("target count = %d, want cap %d", len(got), conversationMentionNotifyMax)
	}
}

func TestConversationMentionSnippet(t *testing.T) {
	if got := conversationMentionSnippet("  hello\n\tworld  "); got != "hello world" {
		t.Fatalf("whitespace not collapsed: %q", got)
	}
	long := strings.Repeat("\u661f", 130)
	got := conversationMentionSnippet(long)
	runes := []rune(got)
	if len(runes) != 121 || runes[120] != '…' {
		t.Fatalf("expected 120 runes + ellipsis, got %d runes", len(runes))
	}
	if !strings.HasPrefix(got, strings.Repeat("\u661f", 120)) {
		t.Fatalf("unexpected truncated prefix: %q", got[:20])
	}
}

func TestConversationMentionNotification(t *testing.T) {
	title, body := conversationMentionNotification("\u5f20\u946b\u6dfc", "\u7814\u53d1\u7fa4", "group", false, "  \u8bf7\u770b\u4e0b\n\u8fd9\u4e2a PR  ")
	if title != "\u5f20\u946b\u6dfc in \u7814\u53d1\u7fa4: mentioned you" {
		t.Fatalf("title = %q", title)
	}
	if body != "\u8bf7\u770b\u4e0b \u8fd9\u4e2a PR" {
		t.Fatalf("body = %q", body)
	}
	title, _ = conversationMentionNotification("\u5f20\u946b\u6dfc", "\u7814\u53d1\u7fa4", "group", true, "\u901a\u77e5\u5168\u5458")
	if title != "\u5f20\u946b\u6dfc in \u7814\u53d1\u7fa4: mentioned everyone" {
		t.Fatalf("mention-all title = %q", title)
	}
	if title, _ := conversationMentionNotification("", "", "dm", false, "hi"); title != "Member in Direct message: mentioned you" {
		t.Fatalf("dm fallback title = %q", title)
	}
	if title, _ := conversationMentionNotification("Alice", "  ", "group", false, "hi"); title != "Alice in Group chat: mentioned you" {
		t.Fatalf("group fallback title = %q", title)
	}
}

func TestNotifyConversationMentionsNoop(t *testing.T) {
	r := &Router{}
	// No webhook service, nil conversation or empty targets: silent no-op, no panic.
	r.notifyConversationMentions(context.Background(), uuid.New(), uuid.New(), []uuid.UUID{uuid.New()}, false, "a", "t", "group", "hi")
	r.notifyConversationMentions(context.Background(), uuid.New(), uuid.New(), nil, false, "a", "t", "group", "hi")
}
