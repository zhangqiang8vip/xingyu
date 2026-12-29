package httpapi

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/xingyu/engine/internal/domain"
)

// The Worker authenticates a short-lived, path-bound hash of the network identity.
// Client-provided IP, role, and quota headers are never trusted.
func (r *Router) askBudget(req *http.Request, site uuid.UUID, sources bool) (bool, error) {
	secret := os.Getenv("VIEWS_IDENTITY_SECRET")
	unavailable := domain.NewError(503, domain.ErrInternal, "quota service unavailable", nil)
	if len(secret) < 20 {
		return false, unavailable
	}
	invalid := domain.NewError(403, domain.ErrForbiddenACL, "invalid gateway proof", nil)
	proof := strings.Split(req.Header.Get("X-Xingyu-Ask"), ".")
	if len(proof) != 3 || len(proof[0]) != 64 {
		return false, invalid
	}
	now := time.Now().UTC()
	stamp, err := strconv.ParseInt(proof[1], 10, 64)
	if err != nil || stamp < now.Unix()-60 || stamp > now.Unix()+5 {
		return false, invalid
	}
	digest := func(parts ...string) []byte {
		h := hmac.New(sha256.New, []byte(secret))
		h.Write([]byte(strings.Join(parts, "\n")))
		return h.Sum(nil)
	}
	sig, err := hex.DecodeString(proof[2])
	if err != nil || !hmac.Equal(sig, digest("ask-v1", req.URL.EscapedPath(), proof[0], proof[1])) {
		return false, invalid
	}
	ctx := req.Context()
	key := proof[0]
	// Connections are pooled by the reverse proxy. Limit verified visitors, not sockets.
	if !r.askLimiter.Allow("ask:" + key) {
		return false, domain.NewError(429, domain.ErrRateLimited, "Too many public questions. Try again later.", nil)
	}
	day := now.Format("2006-01-02")
	signed := false
	searchLimit := 30
	if _, err := req.Cookie("xingyu_session"); err == nil || req.Header.Get("Authorization") != "" {
		if pc, e := r.authenticate(req); e == nil && pc.AuthMethod == "session" {
			var operator bool
			err = r.svc.AdminPool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM public_qa_operators o JOIN publication_sites s ON s.id=o.site_id JOIN principals p ON p.id=o.principal_id
 WHERE o.site_id=$1 AND o.principal_id=$2 AND s.tenant_id=$3 AND o.verified_at<=now() AND p.status='active' AND s.status='active')`, site, pc.ActorID, pc.TenantID).Scan(&operator)
			if err != nil {
				return false, unavailable
			}
			if operator {
				return false, nil
			}
			signed = true
			searchLimit = 100
			key = hex.EncodeToString(digest("qa-user", day, pc.ActorID.String()))
		}
	}
	charge := func(mode string, limit int) (bool, error) {
		var ok bool
		err := r.svc.AdminPool.QueryRow(ctx, `WITH expired AS (DELETE FROM public_qa_daily WHERE day<$2::date-7), charged AS (
 INSERT INTO public_qa_daily(site_id,day,identity_hash,signed_in,mode,attempts) VALUES($1,$2::date,$3,$4,$5,1)
 ON CONFLICT(site_id,day,identity_hash,signed_in,mode) DO UPDATE SET attempts=public_qa_daily.attempts+1
 WHERE public_qa_daily.attempts<$6 RETURNING attempts)
 SELECT EXISTS(SELECT 1 FROM charged)`, site, day, key, signed, mode, limit).Scan(&ok)
		if err != nil {
			return false, unavailable
		}
		return ok, nil
	}
	if !sources {
		ok, e := charge("model", 100)
		if e != nil || ok {
			return false, e
		}
	}
	ok, e := charge("search", searchLimit)
	if e != nil {
		return false, e
	}
	if !ok {
		return false, domain.NewError(429, domain.ErrRateLimited, "Daily search quota exhausted", nil)
	}
	return !sources, nil
}
