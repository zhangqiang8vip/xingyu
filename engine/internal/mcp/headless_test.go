package mcp

import (
	"context"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/xingyu/engine/internal/domain"
)

func TestHeadlessResources(t *testing.T) {
	srv := NewServer(nil, nil, nil, nil, nil, nil, nil, nil)
	pc := &domain.PrincipalContext{TenantID: uuid.New(), ActorID: uuid.New(), ToolProfiles: []string{"reader"}}
	resp := srv.Dispatch(context.Background(), pc, RPCRequest{
		JSONRPC: "2.0", ID: []byte("1"), Method: "resources/list",
	})
	if resp.Error != nil {
		t.Fatal(resp.Error)
	}
	found := false
	for _, item := range resp.Result.(map[string]any)["resources"].([]map[string]any) {
		if strings.HasPrefix(item["uri"].(string), "ui://") || strings.HasPrefix(item["mimeType"].(string), "text/html") {
			t.Fatalf("unexpected UI resource %v", item["uri"])
		}
		found = found || item["uri"] == "xingyu://tools/catalog"
	}
	if !found {
		t.Fatal("missing tool catalog")
	}
}
