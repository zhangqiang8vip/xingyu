package mcp

import (
	"context"
	"encoding/json"
	"os"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/xingyu/engine/internal/auth"
	"github.com/xingyu/engine/internal/components"
	"github.com/xingyu/engine/internal/config"
	"github.com/xingyu/engine/internal/db"
	"github.com/xingyu/engine/internal/doc"
	"github.com/xingyu/engine/internal/domain"
	"github.com/xingyu/engine/internal/guomi"
	"github.com/xingyu/engine/internal/rag"
	"github.com/xingyu/engine/internal/space"
)

func TestFederatedTenantsLive(t *testing.T) {
	if os.Getenv("XINGYU_LIVE_DB_TEST") != "1" {
		t.Skip("set XINGYU_LIVE_DB_TEST=1 to run live federated tenant MCP test")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	cfg := config.Load()
	adminPool, err := db.Connect(ctx, cfg.DatabaseMigratorURL)
	if err != nil {
		t.Fatalf("connect migrator db: %v", err)
	}
	defer adminPool.Close()
	if err := adminPool.Migrate(ctx); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	appPool, err := db.Connect(ctx, cfg.DatabaseAppURL)
	if err != nil {
		t.Fatalf("connect app db: %v", err)
	}
	defer appPool.Close()

	authSvc := auth.NewService(appPool, adminPool)
	spaceSvc := space.NewService(appPool, authSvc, 16)
	catalog, err := components.LoadCoreCatalog()
	if err != nil {
		t.Fatalf("load catalog: %v", err)
	}
	docSvc := doc.NewService(appPool, authSvc, catalog)
	ragSvc := rag.NewService(appPool, appPool, authSvc, catalog, nil)
	srv := NewServer(authSvc, spaceSvc, docSvc, ragSvc, nil, nil, nil, catalog)
	srv.SetDB(appPool)
	srv.SetAdminPool(adminPool)

	suffix := domain.RandomHex(5)
	tenantA, tenantB, tenantC := domain.NewID(), domain.NewID(), domain.NewID()
	alice, bob, carol := domain.NewID(), domain.NewID(), domain.NewID()
	wsA, wsB, wsC := domain.NewID(), domain.NewID(), domain.NewID()
	spA, spBShared, spBPrivate, spC := domain.NewID(), domain.NewID(), domain.NewID(), domain.NewID()

	cleanup := func() {
		for _, tid := range []uuid.UUID{tenantA, tenantB, tenantC} {
			_ = adminPool.WithTenantTx(ctx, tid, func(tx pgx.Tx) error {
				for _, tbl := range []string{
					"rag_query_logs", "document_chunks", "document_versions", "document_addresses",
					"documents", "space_closure", "spaces", "acl_grants", "tenant_members",
					"audit_events", "workspaces", "principal_credentials",
				} {
					_, _ = tx.Exec(ctx, "DELETE FROM "+tbl+" WHERE tenant_id = $1", tid)
				}
				return nil
			})
			_, _ = adminPool.Exec(ctx, `DELETE FROM tenants WHERE id = $1`, tid)
		}
		for _, uid := range []uuid.UUID{alice, bob, carol} {
			_, _ = adminPool.Exec(ctx, `DELETE FROM principals WHERE id = $1`, uid)
		}
	}
	defer cleanup()

	seedTenant := func(tid, owner, wsID uuid.UUID, slug, name, email string) {
		if _, err := adminPool.Exec(ctx, `INSERT INTO tenants (id, slug, name, tenant_type) VALUES ($1,$2,$3,'personal')`, tid, slug, name); err != nil {
			t.Fatalf("insert tenant %s: %v", slug, err)
		}
		if _, err := adminPool.Exec(ctx, `INSERT INTO principals (id, principal_type, handle, display_name, email) VALUES ($1,'user',$2,$3,$4)`, owner, slug, name, email); err != nil {
			t.Fatalf("insert principal %s: %v", slug, err)
		}
		if err := adminPool.WithTenantTx(ctx, tid, func(tx pgx.Tx) error {
			if _, err := tx.Exec(ctx, `INSERT INTO workspaces (id, tenant_id, slug, name, workspace_type, owner_principal_id) VALUES ($1,$2,'personal',$3,'personal',$4)`, wsID, tid, name+" WS", owner); err != nil {
				return err
			}
			_, err := tx.Exec(ctx, `INSERT INTO acl_grants (id, tenant_id, subject_type, subject_id, resource_type, resource_id, role, effect, grant_source, grant_status, granted_by) VALUES ($1,$2,'user',$3,'tenant',$2,'owner','allow','system','active',$3)`, domain.NewID(), tid, owner)
			return err
		}); err != nil {
			t.Fatalf("seed tenant %s: %v", slug, err)
		}
	}
	seedSpace := func(tid, owner, wsID, spID uuid.UUID, slug, name string) {
		if err := adminPool.WithTenantTx(ctx, tid, func(tx pgx.Tx) error {
			if _, err := tx.Exec(ctx, `INSERT INTO spaces (id, tenant_id, workspace_id, slug, name, description) VALUES ($1,$2,$3,$4,$5,'test')`, spID, tid, wsID, slug, name); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `INSERT INTO space_closure (tenant_id, ancestor_id, descendant_id, depth) VALUES ($1,$2,$2,0)`, tid, spID); err != nil {
				return err
			}
			_, err := tx.Exec(ctx, `INSERT INTO acl_grants (id, tenant_id, subject_type, subject_id, resource_type, resource_id, role, effect, grant_source, grant_status, granted_by) VALUES ($1,$2,'user',$3,'space',$4,'owner','allow','direct','active',$3)`, domain.NewID(), tid, owner, spID)
			return err
		}); err != nil {
			t.Fatalf("seed space %s: %v", slug, err)
		}
	}

	seedTenant(tenantA, alice, wsA, "fed-a-"+suffix, "Alice", "fed-a-"+suffix+"@test.local")
	seedTenant(tenantB, bob, wsB, "fed-b-"+suffix, "Bob", "fed-b-"+suffix+"@test.local")
	seedTenant(tenantC, carol, wsC, "fed-c-"+suffix, "Carol", "fed-c-"+suffix+"@test.local")

	seedSpace(tenantA, alice, wsA, spA, "alice-root", "Alice Root")
	seedSpace(tenantB, bob, wsB, spBShared, "video-prod-"+suffix, "VideoProd")
	seedSpace(tenantB, bob, wsB, spBPrivate, "bob-secret-"+suffix, "BobSecret")
	seedSpace(tenantC, carol, wsC, spC, "carol-root", "Carol Root")

	// Grant Alice editor ONLY on Bob's VideoProd space.
	grantID := domain.NewID()
	if err := adminPool.WithTenantTx(ctx, tenantB, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `INSERT INTO acl_grants (id, tenant_id, subject_type, subject_id, resource_type, resource_id, role, effect, grant_source, grant_status, granted_by) VALUES ($1,$2,'user',$3,'space',$4,'editor','allow','direct','active',$5)`, grantID, tenantB, alice, spBShared, bob)
		return err
	}); err != nil {
		t.Fatalf("grant alice editor: %v", err)
	}

	token := "fedtoken" + suffix
	alicePC := &domain.PrincipalContext{
		TenantID:     tenantA,
		ActorID:      alice,
		ActorType:    "user",
		TenantRole:   auth.TenantRoleOwner,
		AuthMethod:   "oauth",
		Scopes:       auth.ScopesForTenantRole(auth.TenantRoleOwner),
		ToolProfiles: []string{"reader", "writer", "publisher", "admin"},
	}
	bobPC := &domain.PrincipalContext{
		TenantID:     tenantB,
		ActorID:      bob,
		ActorType:    "user",
		TenantRole:   auth.TenantRoleOwner,
		Scopes:       auth.ScopesForTenantRole(auth.TenantRoleOwner),
		ToolProfiles: []string{"reader", "writer"},
	}
	carolPC := &domain.PrincipalContext{
		TenantID:     tenantC,
		ActorID:      carol,
		ActorType:    "user",
		TenantRole:   auth.TenantRoleOwner,
		Scopes:       auth.ScopesForTenantRole(auth.TenantRoleOwner),
		ToolProfiles: []string{"reader", "writer"},
	}

	sharedDoc, err := docSvc.Create(ctx, bobPC, doc.CreateInput{
		SpaceID: spBShared, Title: "Video Guide " + token, Slug: "video-guide-" + suffix,
		ContentMarkdown: "# Video Guide\nWorkflow keyword " + token + " is shared with Alice.\n",
	})
	if err != nil {
		t.Fatalf("create shared doc: %v", err)
	}
	_ = ragSvc.IndexDocument(ctx, tenantB, sharedDoc.ID)

	secretDoc, err := docSvc.Create(ctx, bobPC, doc.CreateInput{
		SpaceID: spBPrivate, Title: "Bob Private " + token, Slug: "bob-private-" + suffix,
		ContentMarkdown: "# Private\nSecret keyword " + token + " must never leak.\n",
	})
	if err != nil {
		t.Fatalf("create bob secret doc: %v", err)
	}
	_ = ragSvc.IndexDocument(ctx, tenantB, secretDoc.ID)

	_, pubHex, kerr := guomi.SM2GenerateKeyPair()
	if kerr != nil {
		t.Fatalf("gen sm2 keypair: %v", kerr)
	}
	env, sealedJSON, serr := guomi.SealDocEnvelope(guomi.DocPayload{
		Title: "H3 Credentials", ContentMarkdown: "secret " + token,
	}, "sm2-test", pubHex, "H3 Credentials")
	if serr != nil {
		t.Fatalf("seal doc envelope: %v", serr)
	}
	encDoc, err := docSvc.Create(ctx, bobPC, doc.CreateInput{
		SpaceID: spBShared, Title: env.MaskTitle, Slug: "h3-cred-" + suffix,
		ContentMarkdown: sealedJSON,
		E2EEEnabled:     true, E2EEKID: env.KID, E2EEAlg: env.Suite,
	})
	if err != nil {
		t.Fatalf("create enc doc: %v", err)
	}
	_ = ragSvc.IndexDocument(ctx, tenantB, encDoc.ID)

	carolDoc, err := docSvc.Create(ctx, carolPC, doc.CreateInput{
		SpaceID: spC, Title: "Carol Unrelated " + token, Slug: "carol-" + suffix,
		ContentMarkdown: "# Carol\nUnrelated keyword " + token + ".\n",
	})
	if err != nil {
		t.Fatalf("create carol doc: %v", err)
	}
	_ = ragSvc.IndexDocument(ctx, tenantC, carolDoc.ID)

	callTool := func(pc *domain.PrincipalContext, name string, args map[string]any) (map[string]any, *RPCError) {
		b, _ := json.Marshal(map[string]any{"name": name, "arguments": args})
		resp := srv.Dispatch(ctx, pc, RPCRequest{JSONRPC: "2.0", ID: []byte("1"), Method: "tools/call", Params: b})
		if resp.Error != nil {
			return nil, resp.Error
		}
		resMap := resp.Result.(map[string]any)
		content := resMap["content"].([]map[string]any)
		var out map[string]any
		_ = json.Unmarshal([]byte(content[0]["text"].(string)), &out)
		if isErr, _ := resMap["isError"].(bool); isErr {
			return out, &RPCError{Code: -32000, Message: content[0]["text"].(string)}
		}
		return out, nil
	}

	// 1. space_list from Alice's tenantA token includes Alice Root + VideoProd ONLY (tagged with tenant_id).
	spOut, rpcErr := callTool(alicePC, "space_list", map[string]any{})
	if rpcErr != nil {
		t.Fatalf("space_list failed: %+v", rpcErr)
	}
	spItems := spOut["spaces"].([]any)
	foundA, foundShared := false, false
	for _, raw := range spItems {
		m := raw.(map[string]any)
		switch m["id"].(string) {
		case spA.String():
			foundA = true
		case spBShared.String():
			foundShared = true
			if m["tenant_id"] != tenantB.String() || m["tenant_name"] != "Bob" {
				t.Fatalf("shared space missing tenant metadata: %+v", m)
			}
		case spBPrivate.String(), spC.String():
			t.Fatalf("LEAKED unshared space: %+v", m)
		}
	}
	if !foundA || !foundShared {
		t.Fatalf("expected Alice Root + VideoProd, got: %+v", spItems)
	}

	// 2. knowledge_search from Alice's tenantA token finds Bob's shared plaintext doc ONLY.
	srOut, rpcErr := callTool(alicePC, "knowledge_search", map[string]any{"query": token, "top_k": 10})
	if rpcErr != nil {
		t.Fatalf("knowledge_search failed: %+v", rpcErr)
	}
	hits := srOut["hits"].([]any)
	if len(hits) != 1 {
		t.Fatalf("expected exactly 1 federated hit, got %d: %+v", len(hits), hits)
	}
	hit0 := hits[0].(map[string]any)
	if hit0["document_id"] != sharedDoc.ID.String() || hit0["tenant_id"] != tenantB.String() {
		t.Fatalf("unexpected hit0: %+v", hit0)
	}
	chunkID := hit0["chunk_id"].(string)

	// 3. document_get (outline + mode=hit) works across tenantB; fails closed on unshared docs.
	docOut, rpcErr := callTool(alicePC, "document_get", map[string]any{"document_id": sharedDoc.ID.String(), "mode": "outline"})
	if rpcErr != nil || docOut["document_id"] != sharedDoc.ID.String() {
		t.Fatalf("cross-tenant document_get outline failed: out=%+v err=%+v", docOut, rpcErr)
	}
	hitOut, rpcErr := callTool(alicePC, "document_get", map[string]any{"chunk_id": chunkID, "mode": "hit"})
	if rpcErr != nil || hitOut["tenant_id"] != tenantB.String() {
		t.Fatalf("cross-tenant document_get hit failed: out=%+v err=%+v", hitOut, rpcErr)
	}
	if _, rpcErr := callTool(alicePC, "document_get", map[string]any{"document_id": secretDoc.ID.String(), "mode": "outline"}); rpcErr == nil {
		t.Fatal("must deny reading Bob's unshared secret doc")
	}
	if _, rpcErr := callTool(alicePC, "document_get", map[string]any{"document_id": carolDoc.ID.String(), "mode": "outline"}); rpcErr == nil {
		t.Fatal("must deny reading Carol's doc")
	}

	// 4. document_patch works with editor ACL on shared space.
	if _, rpcErr := callTool(alicePC, "document_patch", map[string]any{
		"document_id": sharedDoc.ID.String(),
		"base_version": sharedDoc.HeadVersion,
		"ops": []map[string]any{{"op": "append", "text": "\nAlice federated edit.\n"}},
	}); rpcErr != nil {
		t.Fatalf("cross-tenant document_patch failed: %+v", rpcErr)
	}

	// 5. Restricted PAT pinned to spA must NOT see tenantB's VideoProd.
	restrictedPC := *alicePC
	restrictedPC.AllowedSpaceIDs = []uuid.UUID{spA}
	rSR, rpcErr := callTool(&restrictedPC, "knowledge_search", map[string]any{"query": token, "top_k": 10})
	if rpcErr != nil {
		t.Fatalf("restricted search failed: %+v", rpcErr)
	}
	if len(rSR["hits"].([]any)) != 0 {
		t.Fatalf("space-restricted PAT leaked cross-tenant hit: %+v", rSR)
	}

	// 6. Downgrading Alice to readonly in tenantB blocks writes while keeping reads.
	if err := adminPool.WithTenantTx(ctx, tenantB, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `INSERT INTO tenant_members (id, tenant_id, principal_id, role, status, invited_by) VALUES ($1,$2,$3,'readonly','active',$4)`, domain.NewID(), tenantB, alice, bob)
		return err
	}); err != nil {
		t.Fatalf("insert readonly override: %v", err)
	}
	if _, rpcErr := callTool(alicePC, "document_patch", map[string]any{
		"document_id": sharedDoc.ID.String(),
		"base_version": 2,
		"ops": []map[string]any{{"op": "append", "text": "forbidden"}},
	}); rpcErr == nil {
		t.Fatal("readonly override in target tenant must block document_patch")
	}
	if _, rpcErr := callTool(alicePC, "document_get", map[string]any{"document_id": sharedDoc.ID.String(), "mode": "outline"}); rpcErr != nil {
		t.Fatalf("readonly override should still allow document_get: %+v", rpcErr)
	}

	// 7. Suspending Alice in tenantB removes tenantB completely from federated search/list.
	if err := adminPool.WithTenantTx(ctx, tenantB, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE tenant_members SET status='suspended' WHERE tenant_id=$1 AND principal_id=$2`, tenantB, alice)
		return err
	}); err != nil {
		t.Fatalf("suspend alice: %v", err)
	}
	sSR, rpcErr := callTool(alicePC, "knowledge_search", map[string]any{"query": token, "top_k": 10})
	if rpcErr != nil {
		t.Fatalf("post-suspend search failed: %+v", rpcErr)
	}
	if len(sSR["hits"].([]any)) != 0 {
		t.Fatalf("suspended member still saw tenantB hit: %+v", sSR)
	}
}
