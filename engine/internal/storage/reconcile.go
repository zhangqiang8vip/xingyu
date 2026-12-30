package storage

import (
	"context"
	"errors"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/xingyu/engine/internal/db"
	"github.com/xingyu/engine/internal/domain"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
)

type CleanupItem struct {
	Key       string    `json:"object_key"`
	ID        uuid.UUID `json:"blob_id"`
	Operation string    `json:"operation,omitempty"`
	Attempts  int       `json:"attempts"`
	Error     string    `json:"last_error,omitempty"`
}

func parseKey(tenant uuid.UUID, key string) (uuid.UUID, bool) {
	p := strings.Split(key, "/")
	if (len(p) != 3 && len(p) != 4) || p[0] != tenant.String() {
		return uuid.Nil, false
	}
	if _, err := time.Parse("20060102", p[1]); err != nil {
		return uuid.Nil, false
	}
	for _, part := range p[2:] {
		id, e := uuid.Parse(part)
		if e != nil || id.String() != part {
			return uuid.Nil, false
		}
	}
	id, _ := uuid.Parse(p[2])
	return id, true
}

// blobReferencedSQL returns a boolean SQL predicate reporting whether the blob
// identified by blobIDExpr (for tenant tenantExpr) is still referenced by
// document bindings, widget artifacts, or exact canonical avatar/cover paths.
func blobReferencedSQL(tenantExpr, blobIDExpr string) string {
	paths := "ARRAY[" +
		"'/api/engine/public/v1/blobs/' || " + blobIDExpr + "::text, " +
		"'/public/v1/blobs/' || " + blobIDExpr + "::text, " +
		"'/api/engine/api/v1/blobs/' || " + blobIDExpr + "::text, " +
		"'/api/v1/blobs/' || " + blobIDExpr + "::text" +
		"]"
	return "(" +
		"EXISTS(SELECT 1 FROM blob_refs WHERE blob_id = " + blobIDExpr + ") " +
		"OR EXISTS(SELECT 1 FROM widget_artifact_versions WHERE source_blob_id = " + blobIDExpr + " OR bundle_blob_id = " + blobIDExpr + ") " +
		"OR EXISTS(SELECT 1 FROM principals WHERE status <> 'deleted' AND avatar_url = ANY(" + paths + ")) " +
		"OR EXISTS(SELECT 1 FROM publication_sites WHERE tenant_id = " + tenantExpr + " AND (theme_config->>'avatar_url' = ANY(" + paths + ") OR theme_config->>'cover_url' = ANY(" + paths + "))) " +
		"OR EXISTS(SELECT 1 FROM agent_profiles WHERE tenant_id = " + tenantExpr + " AND avatar_url = ANY(" + paths + ")) " +
		"OR EXISTS(SELECT 1 FROM agent_conversations WHERE tenant_id = " + tenantExpr + " AND deleted_at IS NULL AND metadata->>'avatar_url' = ANY(" + paths + "))" +
		")"
}

// reconcile locks the intent before touching storage. A committed finalization
// removes that intent, so a lost commit acknowledgement cannot destroy live data.
func (s *Service) reconcile(ctx context.Context, tenant uuid.UUID, key string, remove, allowWriting bool) (string, error) {
	id, ok := parseKey(tenant, key)
	if !ok {
		return "", domain.NewError(400, domain.ErrBadRequest, "invalid object key", nil)
	}
	var op, status string
	var delayed bool
	conflict := domain.NewError(409, domain.ErrConflict, "object is present, still referenced or already resolved", nil)
	err := s.pool.WithTenantTx(ctx, tenant, func(tx pgx.Tx) error {
		var state string
		err := tx.QueryRow(ctx, "SELECT lifecycle_state FROM blobs WHERE id=$1 AND object_key=$2 FOR UPDATE", id, key).Scan(&state)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		err = tx.QueryRow(ctx, "SELECT operation,status FROM blob_cleanup WHERE tenant_id=$1 AND object_key=$2 AND blob_id=$3 FOR UPDATE", tenant, key, id).Scan(&op, &status)
		if errors.Is(err, pgx.ErrNoRows) {
			return domain.NewError(404, domain.ErrNotFound, "unknown cleanup item", nil)
		}
		if err != nil {
			return err
		}
		if status == "resolved" || (!allowWriting && status == "writing") {
			return conflict
		}
		if op == "upload_rollback" && state != "" || op == "delete" && state != "orphan_marked" || op == "expired_unbound" && (state != "finalized" || remove) {
			return conflict
		}
		if state != "" {
			var used bool
			query := "SELECT " + blobReferencedSQL("b.tenant_id", "b.id") + " FROM (SELECT $1::uuid AS tenant_id, $2::uuid AS id) b"
			if err := tx.QueryRow(ctx, query, tenant, id).Scan(&used); err != nil {
				return err
			}
			if used {
				return conflict
			}
		}
		if remove {
			if err := s.store.Delete(ctx, key); err != nil {
				delayed = true
				_, e := tx.Exec(ctx, "UPDATE blob_cleanup SET status='pending',attempts=attempts+1,last_error='storage delete failed',updated_at=now() WHERE tenant_id=$1 AND object_key=$2", tenant, key)
				return e
			}
		} else {
			f, e := s.store.Open(ctx, key)
			if e == nil {
				f.Close()
				return conflict
			}
			if !errors.Is(e, fs.ErrNotExist) {
				return domain.NewError(503, domain.ErrInternal, "cannot verify object absence", nil)
			}
		}
		if state != "" {
			if _, err := tx.Exec(ctx, "UPDATE blobs SET lifecycle_state='deleted',deleted_at=now() WHERE id=$1 AND object_key=$2", id, key); err != nil {
				return err
			}
		}
		if op == "upload_rollback" && status == "writing" {
			_, err = tx.Exec(ctx, "DELETE FROM blob_cleanup WHERE tenant_id=$1 AND object_key=$2", tenant, key)
		} else {
			_, err = tx.Exec(ctx, "UPDATE blob_cleanup SET status='resolved',updated_at=now() WHERE tenant_id=$1 AND object_key=$2", tenant, key)
		}
		return err
	})
	if err != nil {
		return "", err
	}
	if delayed {
		return "", domain.NewError(http.StatusServiceUnavailable, domain.ErrInternal, "object cleanup pending for "+id.String(), nil)
	}
	return op, nil
}

func (s *Service) RetryCleanup(ctx context.Context, tenant uuid.UUID, key string) (string, error) {
	return s.reconcile(ctx, tenant, key, true, false)
}

func (s *Service) Resolve(ctx context.Context, tenant uuid.UUID, key string) (string, error) {
	return s.reconcile(ctx, tenant, key, false, false)
}

func (s *Service) Queue(ctx context.Context, tenant uuid.UUID, after string, limit int) ([]CleanupItem, error) {
	out := []CleanupItem{}
	err := s.pool.WithTenantTx(ctx, tenant, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, "SELECT object_key,blob_id,operation,attempts,last_error FROM blob_cleanup WHERE tenant_id=$1 AND status='pending' AND object_key>$2 ORDER BY object_key LIMIT $3", tenant, after, limit)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var it CleanupItem
			if err = rows.Scan(&it.Key, &it.ID, &it.Operation, &it.Attempts, &it.Error); err != nil {
				return err
			}
			out = append(out, it)
		}
		return rows.Err()
	})
	return out, err
}

// Scan only queues a review. Rebinding or a still-present object blocks resolution.
func (s *Service) Scan(ctx context.Context, tenant uuid.UUID, days int) (int64, error) {
	if days < 1 || days > 3650 {
		return 0, domain.NewError(400, domain.ErrBadRequest, "invalid retention", nil)
	}
	var n int64
	err := s.pool.WithTenantTx(ctx, tenant, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `INSERT INTO blob_cleanup(tenant_id,blob_id,object_key,operation,status,attempts)
 SELECT tenant_id,id,object_key,'expired_unbound','pending',1 FROM blobs b WHERE tenant_id=$1 AND lifecycle_state='finalized' AND deleted_at IS NULL
 AND unbound_at<now()-make_interval(days=>$2)
 AND NOT `+blobReferencedSQL("b.tenant_id", "b.id")+`
 ON CONFLICT(tenant_id,object_key) DO UPDATE SET attempts=blob_cleanup.attempts+1,updated_at=now() WHERE blob_cleanup.status='pending' AND blob_cleanup.operation='expired_unbound'`, tenant, days)
		n = tag.RowsAffected()
		return err
	})
	return n, err
}

// WalkDir does not follow directory symlinks. Only canonical keys beneath the
// authenticated tenant's own prefix can appear in the report.
func (s *Service) Inventory(ctx context.Context, tenant uuid.UUID, after string, limit int) ([]CleanupItem, error) {
	local, ok := s.store.(*LocalVolumeStore)
	if !ok {
		return nil, domain.NewError(503, domain.ErrInternal, "inventory unsupported by storage backend", nil)
	}
	found := []CleanupItem{}
	base := filepath.Join(local.root, tenant.String())
	keys := []string{}
	flush := func() error {
		if len(keys) == 0 {
			return nil
		}
		err := s.pool.WithTenantTx(ctx, tenant, func(tx pgx.Tx) error {
			rows, err := tx.Query(ctx, `SELECT k FROM unnest($1::text[]) k WHERE NOT EXISTS(SELECT FROM blobs WHERE object_key=k AND lifecycle_state<>'deleted') AND NOT EXISTS(SELECT FROM blob_cleanup WHERE object_key=k AND status='writing') ORDER BY k`, keys)
			if err != nil {
				return err
			}
			defer rows.Close()
			for rows.Next() {
				var k string
				if err := rows.Scan(&k); err != nil {
					return err
				}
				id, _ := parseKey(tenant, k)
				found = append(found, CleanupItem{Key: k, ID: id})
				if len(found) >= limit {
					break
				}
			}
			return rows.Err()
		})
		keys = keys[:0]
		return err
	}
	err := filepath.WalkDir(base, func(path string, d fs.DirEntry, e error) error {
		if e != nil {
			if path == base && os.IsNotExist(e) {
				return nil
			}
			return e
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if !d.Type().IsRegular() {
			return nil
		}
		rel, e := filepath.Rel(local.root, path)
		if e != nil {
			return e
		}
		k := filepath.ToSlash(rel)
		if _, ok := parseKey(tenant, k); !ok || k <= after {
			return nil
		}
		keys = append(keys, k)
		if len(keys) >= 128 {
			if e := flush(); e != nil {
				return e
			}
			if len(found) >= limit {
				return fs.SkipAll
			}
		}
		return nil
	})
	if err == nil {
		err = flush()
	}
	return found, err
}

func (s *Service) CleanupOrphans(ctx context.Context, pool *db.Pool) (int, error) {
	// Pending sessions have no object at their base key. Each attempted PUT has
	// its own durable child key and is picked up separately after the lease.
	_, err := pool.Exec(ctx, "UPDATE blobs SET lifecycle_state='deleted',deleted_at=now() WHERE lifecycle_state='pending' AND created_at<now()-interval '24 hours'")
	if err != nil {
		return 0, err
	}
	rows, err := pool.Query(ctx, `SELECT tenant_id,object_key FROM blob_cleanup WHERE
 (status='writing' AND created_at<now()-interval '24 hours') OR
 (status='pending' AND operation IN ('upload_rollback','delete') AND updated_at<now()-interval '5 minutes')
 ORDER BY updated_at LIMIT 100`)
	if err != nil {
		return 0, err
	}
	jobs, err := pgx.CollectRows(rows, pgx.RowToStructByPos[struct {
		Tenant uuid.UUID
		Key    string
	}])
	if err != nil {
		return 0, err
	}
	var last error
	done := 0
	for _, job := range jobs {
		if _, err := s.reconcile(ctx, job.Tenant, job.Key, true, true); err != nil {
			last = err
		} else {
			done++
		}
	}
	return done, last
}
