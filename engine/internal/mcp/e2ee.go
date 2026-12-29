package mcp

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"regexp"
	"strings"

	"github.com/google/uuid"
	"github.com/xingyu/engine/internal/domain"
	"github.com/xingyu/engine/internal/guomi"
	"github.com/xingyu/engine/internal/rag"
)

type e2eeCtxKey struct{}

const EnvE2EEPrivateKey = "XINGYU_E2EE_PRIVATE_KEY"
const HeaderE2EEPrivateKey = "X-Xingyu-E2EE-Key"

// WithE2EEPrivateKey attaches a request-scoped or stdio-scoped SM2 or RSA private key into context.
func WithE2EEPrivateKey(ctx context.Context, rawPriv string) context.Context {
	clean := normalizePrivKey(rawPriv)
	if clean == "" {
		return ctx
	}
	return context.WithValue(ctx, e2eeCtxKey{}, clean)
}

func normalizePrivKey(raw string) string {
	info, err := guomi.ResolvePrivateKeyInfo(raw)
	if err != nil {
		return ""
	}
	return info.PrivateKey
}

// ResolveMCPPrivateKey resolves an authorized SM2 or RSA private key strictly in memory from:
// 1. Explicit tool call argument `private_key`
// 2. Request header `X-Xingyu-E2EE-Key` or CLI `-e2ee-key` flag (supports `base64:` PEM for RSA)
// 3. Process environment variable `XINGYU_E2EE_PRIVATE_KEY`
// 4. Ephemeral RAM lease activated via `POST /api/v1/e2ee/mcp-unlock`
func (s *Server) ResolveMCPPrivateKey(ctx context.Context, pc *domain.PrincipalContext, explicitParam string) (privKey, source string) {
	if p := normalizePrivKey(explicitParam); p != "" {
		return p, "param"
	}
	if ctxVal, ok := ctx.Value(e2eeCtxKey{}).(string); ok && ctxVal != "" {
		return ctxVal, "header_or_flag"
	}
	if envKey := normalizePrivKey(os.Getenv(EnvE2EEPrivateKey)); envKey != "" {
		return envKey, "env"
	}
	if s.ragSvc != nil {
		if sess, ok := s.ragSvc.GetMCPUnlock(pc.TenantID, pc.EffectiveUserID()); ok {
			return sess.PrivateHex, "ram_lease"
		}
	}
	return "", ""
}

// ResolveMCPKeyForEncrypt finds target `(kid, pubKey, privKeyForSearchIndex)` for creating/updating encrypted docs.
// Supports both SM2 hex and RSA PEM keys; falls back to the caller's active registered key in `user_e2ee_keys`.
func (s *Server) ResolveMCPKeyForEncrypt(ctx context.Context, pc *domain.PrincipalContext, explicitPub, explicitPriv string) (kid, pubKey, resolvedPriv string, err error) {
	resolvedPriv, _ = s.ResolveMCPPrivateKey(ctx, pc, explicitPriv)

	if p := strings.TrimSpace(explicitPub); p != "" {
		info, pErr := guomi.ResolvePublicKeyInfo(p)
		if pErr != nil {
			return "", "", "", domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "invalid E2EE public_key: "+pErr.Error(), nil)
		}
		if resolvedPriv != "" {
			if privInfo, err := guomi.ResolvePrivateKeyInfo(resolvedPriv); err != nil || privInfo.Suite != info.Suite {
				resolvedPriv = ""
			}
		}
		return info.KIDPrefix + info.Fingerprint[:8], info.PublicKey, resolvedPriv, nil
	}

	if resolvedPriv != "" {
		if info, pErr := guomi.ResolvePrivateKeyInfo(resolvedPriv); pErr == nil {
			return info.KIDPrefix + info.Fingerprint[:8], info.PublicKey, info.PrivateKey, nil
		}
	}

	if s.docSvc != nil {
		keys, lErr := s.docSvc.ListE2EEKeys(ctx, pc, "self")
		if lErr == nil {
			for _, k := range keys {
				if k.Status == "active" && k.PublicKey != "" {
					return k.KID, k.PublicKey, "", nil
				}
			}
		}
	}
	return "", "", "", domain.NewError(http.StatusBadRequest, domain.ErrBadRequest, "encrypt=true requires an SM2 or RSA public/private key. Supply public_key/private_key or configure XINGYU_E2EE_PRIVATE_KEY locally.", nil)
}

var mcpVaultStripPattern = regexp.MustCompile("(?s)```xingyu-vault\\s*\\n(.*?)```")
var mcpVaultInlinePattern = regexp.MustCompile("`xyv1:([A-Za-z0-9_-]+)`")

func splitMarkdownForBlindIndex(title, summary, md string) []string {
	clean := mcpVaultStripPattern.ReplaceAllStringFunc(md, func(full string) string {
		m := mcpVaultStripPattern.FindStringSubmatch(full)
		if len(m) < 2 {
			return "Encrypted credential"
		}
		var hdr struct {
			Title string `json:"title"`
			Hint  string `json:"hint"`
		}
		if json.Unmarshal([]byte(m[1]), &hdr) == nil {
			return strings.TrimSpace(hdr.Title + " " + hdr.Hint)
		}
		return "Encrypted credential"
	})
	clean = mcpVaultInlinePattern.ReplaceAllStringFunc(clean, func(full string) string {
		rawJSON, ok := guomi.ParseInlineVaultToken(full)
		if !ok {
			return "Encrypted credential"
		}
		var hdr struct {
			Title string `json:"title"`
		}
		if json.Unmarshal([]byte(rawJSON), &hdr) == nil && strings.TrimSpace(hdr.Title) != "" {
			return strings.TrimSpace(hdr.Title)
		}
		return "Encrypted credential"
	})
	rawLines := strings.Split(clean, "\n")
	slices := make([]string, 0, 8)
	var cur strings.Builder
	for _, line := range rawLines {
		if strings.HasPrefix(strings.TrimSpace(line), "#") && cur.Len() > 0 {
			slices = append(slices, strings.TrimSpace(title+" "+summary+"\n"+cur.String()))
			cur.Reset()
		}
		cur.WriteString(line)
		cur.WriteByte('\n')
		if cur.Len() >= 800 {
			slices = append(slices, strings.TrimSpace(title+" "+summary+"\n"+cur.String()))
			cur.Reset()
		}
	}
	if cur.Len() > 0 {
		slices = append(slices, strings.TrimSpace(title+" "+summary+"\n"+cur.String()))
	}
	if len(slices) == 0 {
		slices = append(slices, strings.TrimSpace(title+" "+summary))
	}
	if len(slices) > 32 {
		slices = slices[:32]
	}
	return slices
}

// IndexEncryptedDocForMCP refreshes blinded RAG chunks (HMAC-SM3 or HMAC-SHA256 tokens + orthogonal vectors)
// when an E2EE write also has a matching private key in RAM.
func (s *Server) IndexEncryptedDocForMCP(ctx context.Context, pc *domain.PrincipalContext, docID uuid.UUID, payload guomi.DocPayload, kid, pubKey, privKey string) int {
	if s.ragSvc == nil || privKey == "" || pubKey == "" {
		return 0
	}
	suite, seedHex, err := guomi.DeriveSearchSeedForKey(privKey)
	if err != nil {
		return 0
	}
	slices := splitMarkdownForBlindIndex(payload.Title, payload.Summary, payload.ContentMarkdown)
	_, _, _, _, rawVecs, _ := s.ragSvc.EmbedStateless(ctx, slices)

	chunks := make([]rag.BlindedChunkInput, 0, len(slices))
	for idx, txt := range slices {
		if txt == "" {
			continue
		}
		tokens, err := guomi.BuildBlindSearchTokensForSuite(suite, seedHex, txt, 256)
		if err != nil {
			continue
		}
		snippet := txt
		if len([]rune(snippet)) > 600 {
			snippet = string([]rune(snippet)[:600])
		}
		envRaw, err := guomi.SealChunkEnvelope(guomi.ChunkPayload{
			Title:   payload.Title,
			ASTPath: payload.Title,
			Snippet: snippet,
		}, kid, pubKey)
		if err != nil {
			continue
		}
		var blindVec []float32
		if idx < len(rawVecs) && len(rawVecs[idx]) > 0 {
			if bv, vErr := guomi.TransformOrthogonalVectorForSuite(suite, seedHex, rawVecs[idx]); vErr == nil {
				blindVec = bv
			}
		}
		chunks = append(chunks, rag.BlindedChunkInput{
			ChunkIndex:   idx,
			StartLine:    idx*20 + 1,
			EndLine:      (idx + 1) * 20,
			EncryptedRaw: envRaw,
			BlindTokens:  tokens,
			BlindVector:  blindVec,
		})
	}
	if len(chunks) == 0 {
		return 0
	}
	stored, err := s.ragSvc.UpsertBlindedChunks(ctx, pc, docID, kid, chunks)
	if err != nil {
		return 0
	}
	return stored
}
