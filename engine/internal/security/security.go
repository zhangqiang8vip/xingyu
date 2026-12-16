package security

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/xingyu/engine/internal/domain"
	"golang.org/x/crypto/argon2"
)

// HashPassword hashes a plaintext password with Argon2id (OWASP recommended parameters).
func HashPassword(password string) (string, error) {
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return "", err
	}
	const (
		timeCost   = 3
		memoryKiB  = 64 * 1024
		threads    = 2
		keyLen     = 32
	)
	hash := argon2.IDKey([]byte(password), salt, timeCost, memoryKiB, threads, keyLen)
	return fmt.Sprintf("$argon2id$v=%d$m=%d,t=%d,p=%d$%s$%s",
		argon2.Version, memoryKiB, timeCost, threads,
		base64.RawStdEncoding.EncodeToString(salt),
		base64.RawStdEncoding.EncodeToString(hash),
	), nil
}

// VerifyPassword verifies a plaintext password against an Argon2id encoded hash.
func VerifyPassword(password, encoded string) bool {
	parts := strings.Split(encoded, "$")
	if len(parts) != 6 || parts[1] != "argon2id" {
		return false
	}
	var mem uint32
	var t uint32
	var p uint8
	if _, err := fmt.Sscanf(parts[3], "m=%d,t=%d,p=%d", &mem, &t, &p); err != nil {
		return false
	}
	salt, err := base64.RawStdEncoding.DecodeString(parts[4])
	if err != nil {
		return false
	}
	expected, err := base64.RawStdEncoding.DecodeString(parts[5])
	if err != nil {
		return false
	}
	got := argon2.IDKey([]byte(password), salt, t, mem, p, uint32(len(expected)))
	return subtle.ConstantTimeCompare(got, expected) == 1
}

// SHA256Hex returns the lowercase SHA-256 hex digest of input.
func SHA256Hex(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}

// SHA256Bytes returns the lowercase SHA-256 hex digest of bytes.
func SHA256Bytes(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

// IsBlockedIP returns true for loopback, private, link-local, multicast, or unspecified IPs.
func IsBlockedIP(ip net.IP) bool {
	if ip == nil {
		return true
	}
	addr, ok := netip.AddrFromSlice(ip)
	if !ok {
		return true
	}
	addr = addr.Unmap()
	return addr.IsLoopback() ||
		addr.IsPrivate() ||
		addr.IsLinkLocalUnicast() ||
		addr.IsLinkLocalMulticast() ||
		addr.IsMulticast() ||
		addr.IsUnspecified() ||
		addr.IsInterfaceLocalMulticast()
}

// ValidateExternalURL checks scheme and host before making outbound requests.
func ValidateExternalURL(rawURL string) (*url.URL, error) {
	u, err := url.Parse(rawURL)
	if err != nil {
		return nil, domain.NewError(http.StatusUnprocessableEntity, domain.ErrSSRFBlocked, "invalid URL", nil)
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return nil, domain.NewError(http.StatusUnprocessableEntity, domain.ErrSSRFBlocked, "only http/https URLs are allowed", nil)
	}
	host := u.Hostname()
	if host == "" || strings.EqualFold(host, "localhost") || strings.HasSuffix(strings.ToLower(host), ".local") {
		return nil, domain.NewError(http.StatusUnprocessableEntity, domain.ErrSSRFBlocked, "local hostnames are blocked", nil)
	}
	if ip := net.ParseIP(host); ip != nil && IsBlockedIP(ip) {
		return nil, domain.NewError(http.StatusUnprocessableEntity, domain.ErrSSRFBlocked, "private or loopback IP is blocked", nil)
	}
	return u, nil
}

// NewSSRFSafeClient builds an HTTP client that resolves DNS and blocks private/loopback/metadata IPs on every hop.
func NewSSRFSafeClient(timeout time.Duration) *http.Client {
	dialer := &net.Dialer{Timeout: 5 * time.Second, KeepAlive: 30 * time.Second}
	transport := &http.Transport{
		MaxIdleConns:        64,
		MaxIdleConnsPerHost: 8,
		IdleConnTimeout:     60 * time.Second,
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			host, port, err := net.SplitHostPort(addr)
			if err != nil {
				return nil, err
			}
			ips, err := net.DefaultResolver.LookupIPAddr(ctx, host)
			if err != nil {
				return nil, err
			}
			if len(ips) == 0 {
				return nil, domain.NewError(http.StatusUnprocessableEntity, domain.ErrSSRFBlocked, "host resolved to no IPs", nil)
			}
			for _, ipAddr := range ips {
				if IsBlockedIP(ipAddr.IP) {
					return nil, domain.NewError(http.StatusUnprocessableEntity, domain.ErrSSRFBlocked, "blocked SSRF target IP", nil)
				}
			}
			return dialer.DialContext(ctx, network, net.JoinHostPort(ips[0].IP.String(), port))
		},
	}
	return &http.Client{
		Timeout:   timeout,
		Transport: transport,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= 3 {
				return domain.NewError(http.StatusUnprocessableEntity, domain.ErrSSRFBlocked, "too many redirects", nil)
			}
			_, err := ValidateExternalURL(req.URL.String())
			return err
		},
	}
}

// RateLimiter implements a lightweight per-key token bucket rate limiter.
type RateLimiter struct {
	mu      sync.Mutex
	buckets map[string]*bucket
	rpm     int
}

type bucket struct {
	tokens float64
	last   time.Time
}

func NewRateLimiter(rpm int) *RateLimiter {
	if rpm <= 0 {
		rpm = 120
	}
	return &RateLimiter{
		buckets: make(map[string]*bucket),
		rpm:     rpm,
	}
}

func (rl *RateLimiter) Allow(key string) bool {
	rl.mu.Lock()
	defer rl.mu.Unlock()

	now := time.Now()
	b, ok := rl.buckets[key]
	if !ok {
		rl.buckets[key] = &bucket{tokens: float64(rl.rpm - 1), last: now}
		return true
	}
	elapsed := now.Sub(b.last).Minutes()
	b.tokens += elapsed * float64(rl.rpm)
	if b.tokens > float64(rl.rpm) {
		b.tokens = float64(rl.rpm)
	}
	b.last = now
	if b.tokens < 1.0 {
		return false
	}
	b.tokens -= 1.0
	return true
}
