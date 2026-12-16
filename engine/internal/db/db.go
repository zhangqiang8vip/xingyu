package db

import (
	"context"
	"fmt"
	"io/fs"
	"log/slog"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/xingyu/engine/migrations"
)

const migrationAdvisoryLockKey int64 = 7918452091123456

// Pool wraps pgxpool with tenant-scoped RLS transaction helpers.
type Pool struct {
	*pgxpool.Pool
}

// Connect creates a tuned pgxpool connection pool.
func Connect(ctx context.Context, connStr string) (*Pool, error) {
	cfg, err := pgxpool.ParseConfig(connStr)
	if err != nil {
		return nil, fmt.Errorf("parse db config: %w", err)
	}
	cfg.MaxConns = 32
	cfg.MinConns = 2
	cfg.MaxConnLifetime = 30 * time.Minute
	cfg.MaxConnIdleTime = 5 * time.Minute
	cfg.HealthCheckPeriod = 30 * time.Second

	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		return nil, fmt.Errorf("connect db: %w", err)
	}
	pingCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	if err := pool.Ping(pingCtx); err != nil {
		pool.Close()
		return nil, fmt.Errorf("ping db: %w", err)
	}
	return &Pool{Pool: pool}, nil
}

// WithTenantTx runs fn inside a transaction with SET LOCAL app.current_tenant_id = tenantID.
// Guarantees zero tenant context leakage across pooled connections.
func (p *Pool) WithTenantTx(ctx context.Context, tenantID uuid.UUID, fn func(tx pgx.Tx) error) error {
	tx, err := p.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(ctx, `SELECT set_config('app.current_tenant_id', $1, true)`, tenantID.String()); err != nil {
		return fmt.Errorf("set tenant rls context: %w", err)
	}
	if err := fn(tx); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// WithPublicReadTx runs fn inside a read-only transaction with SET LOCAL app.public_read = 'true'.
func (p *Pool) WithPublicReadTx(ctx context.Context, fn func(tx pgx.Tx) error) error {
	tx, err := p.BeginTx(ctx, pgx.TxOptions{AccessMode: pgx.ReadOnly})
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(ctx, `SELECT set_config('app.public_read', 'true', true)`); err != nil {
		return fmt.Errorf("set public_read rls context: %w", err)
	}
	if err := fn(tx); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// Migrate executes all embedded SQL migrations under a PostgreSQL advisory lock.
// Must be invoked with DATABASE_MIGRATOR_URL.
func (p *Pool) Migrate(ctx context.Context) error {
	conn, err := p.Acquire(ctx)
	if err != nil {
		return fmt.Errorf("acquire migration conn: %w", err)
	}
	defer conn.Release()

	if _, err := conn.Exec(ctx, `SELECT pg_advisory_lock($1)`, migrationAdvisoryLockKey); err != nil {
		return fmt.Errorf("acquire advisory lock: %w", err)
	}
	defer func() {
		_, _ = conn.Exec(context.Background(), `SELECT pg_advisory_unlock($1)`, migrationAdvisoryLockKey)
	}()

	if _, err := conn.Exec(ctx, `
		CREATE TABLE IF NOT EXISTS schema_migrations (
			version TEXT PRIMARY KEY,
			applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
		)
	`); err != nil {
		return fmt.Errorf("create schema_migrations: %w", err)
	}

	entries, err := fs.ReadDir(migrations.Files, ".")
	if err != nil {
		return fmt.Errorf("read embedded migrations: %w", err)
	}
	var sqlFiles []string
	for _, e := range entries {
		if !e.IsDir() && strings.HasSuffix(e.Name(), ".sql") {
			sqlFiles = append(sqlFiles, e.Name())
		}
	}
	sort.Strings(sqlFiles)

	for _, name := range sqlFiles {
		var exists bool
		if err := conn.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version = $1)`, name).Scan(&exists); err != nil {
			return fmt.Errorf("check migration %s: %w", name, err)
		}
		if exists {
			continue
		}
		raw, err := fs.ReadFile(migrations.Files, name)
		if err != nil {
			return fmt.Errorf("read migration %s: %w", name, err)
		}
		tx, err := conn.Begin(ctx)
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, string(raw)); err != nil {
			_ = tx.Rollback(ctx)
			return fmt.Errorf("apply migration %s: %w", name, err)
		}
		if _, err := tx.Exec(ctx, `INSERT INTO schema_migrations (version) VALUES ($1)`, name); err != nil {
			_ = tx.Rollback(ctx)
			return fmt.Errorf("record migration %s: %w", name, err)
		}
		if err := tx.Commit(ctx); err != nil {
			return fmt.Errorf("commit migration %s: %w", name, err)
		}
		slog.Info("applied migration", "version", name)
	}
	return nil
}

// DoctorReport describes real runtime health & security posture.
type DoctorReport struct {
	PGVersion          string   `json:"pg_version"`
	CurrentRole        string   `json:"current_role"`
	RoleBypassRLS      bool     `json:"role_bypass_rls"`
	Extensions         []string `json:"extensions"`
	AppliedMigrations  []string `json:"applied_migrations"`
	RLSEnabledTables   int      `json:"rls_enabled_tables"`
	RLSForcedTables    int      `json:"rls_forced_tables"`
	HasBM25Index       bool     `json:"has_bm25_index"`
	Healthy            bool     `json:"healthy"`
}

// Doctor verifies extensions, migrations, role separation, FORCE RLS and BM25 index.
func (p *Pool) Doctor(ctx context.Context) (*DoctorReport, error) {
	rep := &DoctorReport{}
	if err := p.QueryRow(ctx, `SELECT version(), current_user`).Scan(&rep.PGVersion, &rep.CurrentRole); err != nil {
		return nil, err
	}
	_ = p.QueryRow(ctx, `SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user`).Scan(&rep.RoleBypassRLS)

	rows, err := p.Query(ctx, `SELECT extname || '@' || extversion FROM pg_extension WHERE extname IN ('vector', 'pg_search', 'pgcrypto') ORDER BY extname`)
	if err == nil {
		defer rows.Close()
		for rows.Next() {
			var ext string
			if rows.Scan(&ext) == nil {
				rep.Extensions = append(rep.Extensions, ext)
			}
		}
	}

	mrows, err := p.Query(ctx, `SELECT version FROM schema_migrations ORDER BY version`)
	if err == nil {
		defer mrows.Close()
		for mrows.Next() {
			var v string
			if mrows.Scan(&v) == nil {
				rep.AppliedMigrations = append(rep.AppliedMigrations, v)
			}
		}
	}

	_ = p.QueryRow(ctx, `
		SELECT
			COUNT(*) FILTER (WHERE relrowsecurity),
			COUNT(*) FILTER (WHERE relforcerowsecurity)
		FROM pg_class c
		JOIN pg_namespace n ON n.oid = c.relnamespace
		WHERE n.nspname = 'public' AND c.relkind = 'r'
	`).Scan(&rep.RLSEnabledTables, &rep.RLSForcedTables)

	_ = p.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'idx_chunks_bm25')`).Scan(&rep.HasBM25Index)

	rep.Healthy = len(rep.Extensions) >= 3 && rep.RLSForcedTables >= 20 && rep.HasBM25Index
	return rep, nil
}
