package httpapi

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"github.com/jackc/pgx/v5"
	"github.com/xingyu/engine/internal/domain"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"
)

// Public counters accept only short-lived proofs from the rate-limited Worker.
// A viewer can retry a proof but the daily row is unique.
func (r *Router) publicView(w http.ResponseWriter, req *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	secret := os.Getenv("VIEWS_IDENTITY_SECRET")
	if secret == "" {
		w.WriteHeader(http.StatusServiceUnavailable)
		return
	}
	parts := strings.Split(req.Header.Get("X-Xingyu-View"), ".")
	if len(parts) != 3 || len(parts[0]) != 64 {
		w.WriteHeader(http.StatusForbidden)
		return
	}
	stamp, err := strconv.ParseInt(parts[1], 10, 64)
	now := time.Now().Unix()
	if err != nil || stamp < now-60 || stamp > now+5 {
		w.WriteHeader(http.StatusForbidden)
		return
	}
	fallback := req.Header.Get("X-Xingyu-View-Site")
	proof, err := hex.DecodeString(parts[2])
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(strings.Join([]string{"view-v1", req.URL.EscapedPath(), fallback, parts[0], parts[1]}, "\n")))
	if err != nil || !hmac.Equal(mac.Sum(nil), proof) {
		w.WriteHeader(http.StatusForbidden)
		return
	}
	handle := req.PathValue("handle")
	if handle == "" {
		handle = fallback
	}
	var counted bool
	err = r.svc.AdminPool.QueryRow(req.Context(), `
 WITH target AS (
  SELECT p.tenant_id,p.site_id,p.logical_publication_id,p.slug
  FROM publications p JOIN publication_sites s ON s.id=p.site_id AND s.tenant_id=p.tenant_id
  JOIN tenants t ON t.id=p.tenant_id
  WHERE s.handle=$1 AND s.status='active' AND t.status='active' AND p.slug=$2
    AND p.is_current AND p.withdrawn_at IS NULL AND p.visibility='public'
  FOR SHARE OF p,s
 ), event AS (
  INSERT INTO publication_readers(tenant_id,site_id,logical_publication_id,viewed_on,visitor_hash)
   SELECT tenant_id,site_id,logical_publication_id,(to_timestamp($4) AT TIME ZONE 'UTC')::date,$3 FROM target
   ON CONFLICT DO NOTHING RETURNING tenant_id
 ), counter AS (
  INSERT INTO post_views(tenant_id,site_id,slug,view_count)
   SELECT tenant_id,site_id,slug,1 FROM target WHERE EXISTS(SELECT FROM event)
   ON CONFLICT(tenant_id,site_id,slug) DO UPDATE SET view_count=post_views.view_count+1,updated_at=now()
   RETURNING id
 ), prune AS (
  DELETE FROM publication_readers WHERE viewed_on<(now() AT TIME ZONE 'UTC')::date-90
 )
 SELECT EXISTS(SELECT FROM counter) FROM target`, handle, req.PathValue("slug"), parts[0], stamp).Scan(&counted)
	if errors.Is(err, pgx.ErrNoRows) {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if err != nil {
		domain.WriteError(w, "", err)
		return
	}
	domain.WriteJSON(w, http.StatusOK, map[string]bool{"counted": counted})
}
