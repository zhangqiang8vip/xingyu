package security

import (
	"bytes"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"io"
	"strings"
	"unicode/utf8"

	"golang.org/x/crypto/scrypt"
)

const (
	scryptV1Prefix          = "scrypt-v1-"
	scryptV1N               = 16384
	scryptV1R               = 8
	scryptV1P               = 1
	scryptV1MinSaltLen      = 16
	scryptV1MaxSaltLen      = 64
	scryptV1MaxPayloadBytes = 512

	scryptV2Prefix  = "scrypt-v2$"
	scryptV2N       = 32768
	scryptV2R       = 8
	scryptV2P       = 3
	scryptV2SaltLen = 16

	legacyScryptKeyLen = 32
)

var (
	scryptV1MaxBodyLen = base64.RawURLEncoding.EncodedLen(scryptV1MaxPayloadBytes)
	scryptV2SaltB64Len = base64.RawURLEncoding.EncodedLen(scryptV2SaltLen)
	scryptV2HashB64Len = base64.RawURLEncoding.EncodedLen(legacyScryptKeyLen)
	scryptV2EncodedLen = len("scrypt-v2$32768$8$3$") + scryptV2SaltB64Len + 1 + scryptV2HashB64Len
)

// VerifyLegacyPassword verifies a plaintext password against legacy Xingyu scrypt-v1
// (admin-auth.ts) and scrypt-v2 (identity.ts) encoded hashes using fixed parameters,
// salt/digest length bounds, strict canonical unpadded base64url decoding, and
// constant-time digest comparison.
//
// Callers remain responsible for enforcing login password length policy (12..256 in the
// TypeScript auth entry points) and rate limiting. Unsupported formats (including
// pbkdf2-sha256 and argon2id) and malformed encodings return false.
//
// For scrypt-v1, salt length is bounded to [16, 64] bytes as defense in depth (the original
// verifier required >= 16 bytes and the generator script emits 20 bytes), and the JSON
// payload must contain exactly the lowercase keys n, r, p, salt, and hash.
func VerifyLegacyPassword(password, encoded string) bool {
	if strings.HasPrefix(encoded, scryptV1Prefix) {
		return verifyLegacyScryptV1(password, encoded[len(scryptV1Prefix):])
	}
	if strings.HasPrefix(encoded, scryptV2Prefix) {
		return verifyLegacyScryptV2(password, encoded)
	}
	return false
}

func verifyLegacyScryptV1(password, body string) bool {
	if len(body) == 0 || len(body) > scryptV1MaxBodyLen {
		return false
	}
	rawPayload, ok := decodeStrictBase64URL(body)
	if !ok || len(rawPayload) > scryptV1MaxPayloadBytes || !utf8.Valid(rawPayload) {
		return false
	}
	salt, expected, ok := parseLegacyScryptV1Payload(rawPayload)
	if !ok {
		return false
	}
	derived, err := scrypt.Key([]byte(password), salt, scryptV1N, scryptV1R, scryptV1P, legacyScryptKeyLen)
	if err != nil {
		return false
	}
	return subtle.ConstantTimeCompare(derived, expected) == 1
}

func verifyLegacyScryptV2(password, encoded string) bool {
	if len(encoded) != scryptV2EncodedLen {
		return false
	}
	parts := strings.Split(encoded, "$")
	if len(parts) != 6 ||
		parts[0] != "scrypt-v2" ||
		parts[1] != "32768" ||
		parts[2] != "8" ||
		parts[3] != "3" ||
		len(parts[4]) != scryptV2SaltB64Len ||
		len(parts[5]) != scryptV2HashB64Len {
		return false
	}
	salt, ok := decodeStrictBase64URL(parts[4])
	if !ok || len(salt) != scryptV2SaltLen {
		return false
	}
	expected, ok := decodeStrictBase64URL(parts[5])
	if !ok || len(expected) != legacyScryptKeyLen {
		return false
	}
	derived, err := scrypt.Key([]byte(password), salt, scryptV2N, scryptV2R, scryptV2P, legacyScryptKeyLen)
	if err != nil {
		return false
	}
	return subtle.ConstantTimeCompare(derived, expected) == 1
}

// parseLegacyScryptV1Payload enforces exact lowercase key names, no duplicate or unknown
// keys, exact integer parameter tokens, unescaped base64url strings, and no trailing data.
func parseLegacyScryptV1Payload(raw []byte) (salt, expected []byte, ok bool) {
	dec := json.NewDecoder(bytes.NewReader(raw))
	tok, err := dec.Token()
	if err != nil {
		return nil, nil, false
	}
	if delim, isDelim := tok.(json.Delim); !isDelim || delim != '{' {
		return nil, nil, false
	}

	var (
		seenN, seenR, seenP, seenSalt, seenHash bool
		saltB64, hashB64                        string
	)
	for dec.More() {
		keyTok, err := dec.Token()
		if err != nil {
			return nil, nil, false
		}
		key, isStr := keyTok.(string)
		if !isStr {
			return nil, nil, false
		}
		var val json.RawMessage
		if err := dec.Decode(&val); err != nil {
			return nil, nil, false
		}
		switch key {
		case "n":
			if seenN || string(val) != "16384" {
				return nil, nil, false
			}
			seenN = true
		case "r":
			if seenR || string(val) != "8" {
				return nil, nil, false
			}
			seenR = true
		case "p":
			if seenP || string(val) != "1" {
				return nil, nil, false
			}
			seenP = true
		case "salt":
			if seenSalt {
				return nil, nil, false
			}
			saltB64, ok = decodeStrictJSONString(val)
			if !ok {
				return nil, nil, false
			}
			seenSalt = true
		case "hash":
			if seenHash {
				return nil, nil, false
			}
			hashB64, ok = decodeStrictJSONString(val)
			if !ok {
				return nil, nil, false
			}
			seenHash = true
		default:
			return nil, nil, false
		}
	}

	endTok, err := dec.Token()
	if err != nil {
		return nil, nil, false
	}
	if delim, isDelim := endTok.(json.Delim); !isDelim || delim != '}' {
		return nil, nil, false
	}
	if _, err := dec.Token(); err != io.EOF {
		return nil, nil, false
	}
	if !seenN || !seenR || !seenP || !seenSalt || !seenHash {
		return nil, nil, false
	}

	salt, ok = decodeStrictBase64URL(saltB64)
	if !ok || len(salt) < scryptV1MinSaltLen || len(salt) > scryptV1MaxSaltLen {
		return nil, nil, false
	}
	expected, ok = decodeStrictBase64URL(hashB64)
	if !ok || len(expected) != legacyScryptKeyLen {
		return nil, nil, false
	}
	return salt, expected, true
}

func decodeStrictJSONString(raw json.RawMessage) (string, bool) {
	if len(raw) < 2 || raw[0] != '"' || raw[len(raw)-1] != '"' {
		return "", false
	}
	inner := raw[1 : len(raw)-1]
	// Base64url values never require JSON escaping.
	if bytes.IndexByte(inner, '\\') >= 0 {
		return "", false
	}
	return string(inner), true
}

// decodeStrictBase64URL accepts only canonical, unpadded RFC 4648 base64url strings without
// whitespace (Go's RawURLEncoding.DecodeString otherwise ignores '\r' and '\n').
func decodeStrictBase64URL(s string) ([]byte, bool) {
	if s == "" {
		return nil, false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		if !((c >= 'A' && c <= 'Z') ||
			(c >= 'a' && c <= 'z') ||
			(c >= '0' && c <= '9') ||
			c == '-' || c == '_') {
			return nil, false
		}
	}
	out, err := base64.RawURLEncoding.Strict().DecodeString(s)
	if err != nil {
		return nil, false
	}
	return out, true
}
