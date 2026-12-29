package mcp

import (
	"context"
	"strings"

	"github.com/xingyu/engine/internal/doc"
	"github.com/xingyu/engine/internal/domain"
	"github.com/xingyu/engine/internal/guomi"
)

// openDocForRead applies the MCP E2EE read contract to a document before returning content:
//   - E2EE doc + matching private key -> opens the SM2/SM4 or RSA/AES-256-GCM envelope in memory
//   - E2EE doc + wrong key -> [E2EE_KEY_MISMATCH] placeholder
//   - E2EE doc + no key -> [E2EE_LOCKED] placeholder
//   - plaintext doc with vault blocks + key -> decrypts vault blocks when revealVaults is enabled
//
// It returns the (possibly copied) document plus the resolved private key hex.
func (s *Server) openDocForRead(ctx context.Context, pc *domain.PrincipalContext, d *doc.Document, explicitKey string, revealVaults *bool) (*doc.Document, string) {
	privHex, _ := s.ResolveMCPPrivateKey(ctx, pc, explicitKey)
	return s.openDocForReadWithKey(d, privHex, revealVaults), privHex
}

// openDocForReadWithKey applies the E2EE/vault read contract using an already-resolved private
// key, so batch readers resolve the key once instead of once per document.
func (s *Server) openDocForReadWithKey(d *doc.Document, privHex string, revealVaults *bool) *doc.Document {
	if d.E2EEEnabled {
		if privHex != "" {
			if opened, decErr := guomi.OpenDocEnvelope(d.ContentMarkdown, privHex); decErr == nil {
				copyDoc := *d
				copyDoc.Title = opened.Title
				copyDoc.Summary = opened.Summary
				copyDoc.Tags = opened.Tags
				copyDoc.ContentMarkdown = opened.ContentMarkdown
				d = &copyDoc
			} else {
				copyDoc := *d
				copyDoc.ContentMarkdown = "[E2EE_KEY_MISMATCH: The supplied private key does not match this document.]"
				d = &copyDoc
			}
		} else {
			copyDoc := *d
			copyDoc.Summary = ""
			copyDoc.ContentMarkdown = "[E2EE_LOCKED: Use a trusted local key or a temporary read-only MCP unlock to open this encrypted document.]"
			d = &copyDoc
		}
	}
	reveal := privHex != ""
	if revealVaults != nil {
		reveal = *revealVaults
	}
	if reveal && privHex != "" && !strings.HasPrefix(d.ContentMarkdown, "[E2EE_") {
		if decryptedMD, cnt := guomi.DecryptMarkdownVaults(d.ContentMarkdown, privHex); cnt > 0 {
			copyDoc := *d
			copyDoc.ContentMarkdown = decryptedMD
			d = &copyDoc
		}
	}
	return d
}
