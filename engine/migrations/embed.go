package migrations

import "embed"

// Files embeds all PostgreSQL SQL migrations into the binary.
//
//go:embed *.sql
var Files embed.FS
