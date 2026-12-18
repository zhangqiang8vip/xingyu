package rag

import (
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/xingyu/engine/internal/guomi"
)

func TestMCPUnlockLifecycle(t *testing.T) {
	priv, _, err := guomi.SM2GenerateKeyPair()
	if err != nil {
		t.Fatal(err)
	}
	svc := &Service{}
	tid := uuid.New()
	pid := uuid.New()

	if st := svc.StatusMCP(tid, pid); st.Unlocked {
		t.Fatal("expected initially locked")
	}

	st, err := svc.UnlockMCP(tid, pid, priv, "kid-1", 10*time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	if !st.Unlocked || st.KID != "kid-1" || st.TTLSeconds <= 0 {
		t.Fatalf("unexpected unlock status: %+v", st)
	}

	sess, ok := svc.GetMCPUnlock(tid, pid)
	if !ok || sess.PrivateHex != priv || sess.SearchSeedHex == "" {
		t.Fatalf("expected active unlock session")
	}

	svc.LockMCP(tid, pid)
	if _, ok := svc.GetMCPUnlock(tid, pid); ok {
		t.Fatal("expected session locked immediately after LockMCP")
	}
}
