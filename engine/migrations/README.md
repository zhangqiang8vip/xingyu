# PostgreSQL migration ledger

The [Go migration runner](../internal/db/db.go) embeds the SQL files in this directory and runs them in lexical filename order. A PostgreSQL advisory lock serializes runners. Each file and its entry in `schema_migrations` commit together. An interrupted run resumes at the first missing filename.

Use **`xingyu-engine migrate`** for schema upgrades. The separate `xingyu-migrate` command imports Markdown through the REST API.

## Find a change

| Files | Responsibility |
| --- | --- |
| 0001–0006 | Core tenant data, row-level security, search, federation, publishing and compatibility |
| 0007–0011 | Rooms, checkpoints, relay claims, registry metadata and encrypted keys |
| 0012–0014 | Search filter pushdown and vector and BM25 indexes |
| 0015–0021 | Room membership, read state, conversations, messages and soft deletion |
| 0022–0029 | Feature overrides, roles, invitations, contacts, templates and message identity |
| 0030–0035 | Webhook delivery, member preferences and uniqueness scopes |
| 0036–0039 | Task orchestration, workflow runs and push subscriptions |
| 0040–0045 | Document addresses, public readers, QA settings, workspace integrity and trashed blobs |
| 0046–0051 | Pending uploads, quotas, reconciliation, grants, organization integrity and OAuth labels |
| [0052](0052_english_label_defaults.sql) | English defaults for newly created preview links and encryption keys |
| [0053](0053_e2ee_multi_algorithm.sql) | Column comments documenting dual E2EE suites (`SM2-SM4-CTR-SM3` and `RSA-OAEP-SHA256-AES-256-GCM`) |

Both [0027_contacts_and_directory.sql](0027_contacts_and_directory.sql) and [0027_workflow_templates.sql](0027_workflow_templates.sql) are intentional entries in the existing ledger. The complete filename is the identity. Preserve both names. The next migration after 0053 is 0054.

## Inspect before upgrading

```sql
SELECT version, applied_at
FROM schema_migrations
ORDER BY version;
```

Compare filenames with the release you plan to run. Do not infer the installed schema from the largest numeric prefix. Migration 0052 changes column defaults without rewriting existing records.

## Add a migration

1. Use a new four-digit prefix and a descriptive English filename. Keep SQL at this directory level for `embed.go`.
2. Check role grants, tenant visibility, rollback behavior and lock duration. The runner already opens a transaction per file.
3. Test a clean installation and an upgrade from an existing ledger. Run the migrator again to verify that completed files are skipped.
4. Document any backfill or compatibility window before deploying. Test destructive recovery procedures only on disposable databases.
