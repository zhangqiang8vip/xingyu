package security

import (
	"bytes"
	"encoding/base64"
	"strings"
	"testing"
)

// Synthetic vectors generated independently with Node.js v22.23.2 node:crypto scryptSync
// using the exact options from site/server/auth/admin-auth.ts and password-kdf.ts.
const (
	synthV1Salt20B64 = "AQgPFh0kKzI5QEdOVVxjanF4f4Y"
	synthV1Hash20B64 = "rCEv1sd4owFTRUQ6OYTngJkJFqJQU8t0FWYk7OS311Y"
	synthV1Encoded20 = "scrypt-v1-eyJuIjoxNjM4NCwiciI6OCwicCI6MSwic2FsdCI6IkFRZ1BGaDBrS3pJNVFFZE9WVnhqYW5GNGY0WSIsImhhc2giOiJyQ0V2MXNkNG93RlRSVVE2T1lUbmdKa0pGcUpRVTh0MEZXWWs3T1MzMTFZIn0"
	synthV1Pass20    = "SynthV1!Pass2026"

	synthV1Encoded16UTF8 = "scrypt-v1-eyJuIjoxNjM4NCwiciI6OCwicCI6MSwic2FsdCI6IkVSZ2ZKaTAwTzBKSlVGZGVaV3h6ZWciLCJoYXNoIjoiT0JoaTdjR0JYOFRqYTM0T1hrSGF0b1lYcnh6TDZPbWtjUzhVSm1TQTJBSSJ9"
	synthV1Pass16UTF8    = "\u661f\u5c7f\u6d4b\u8bd5\u5bc6\u7801-v1-2026"

	synthV1Encoded64 = "scrypt-v1-eyJuIjoxNjM4NCwiciI6OCwicCI6MSwic2FsdCI6IklTZ3ZOajFFUzFKWllHZHVkWHlEaXBHWW42YXR0THZDeWREWDN1WHM4X29CQ0E4V0hTUXJNamxBUjA1VlhHTnFjWGhfaG8yVW02S3BzTGUteGN6VDJnIiwiaGFzaCI6IjJVYUFXRmVLOEI3WmtpczRQcEtpVnltVGlqRTMtV09rTkZMMnI2NjZ3S28ifQ"
	synthV1Pass64    = "SynthV1MaxSalt!2026"

	synthV1EncodedShort = "scrypt-v1-eyJuIjoxNjM4NCwiciI6OCwicCI6MSwic2FsdCI6IlFVaFBWbDFrYTNKNWdJZU9sWnlqcXJHNHY4WSIsImhhc2giOiJOaVViOXF6N2s0ci14Sl81Y0lrVVNMYXUyVkxPOFFwS0R4WFc3Qmc3VXVZIn0"
	synthV1PassShort    = "short-pw"

	// Authentic scrypt digests with out-of-range salt/hash lengths to prove length bounds are enforced.
	synthV1Encoded15   = "scrypt-v1-eyJuIjoxNjM4NCwiciI6OCwicCI6MSwic2FsdCI6IkJRd1RHaUVvTHpZOVJFdFNXV0JuIiwiaGFzaCI6IlNYNXBBbFVvdl9VN0QxdFpUVmx4Z1FUNWlUVXRnbkwxQ01kOHVvUHZqN2MifQ"
	synthV1Pass15      = "SynthV1Salt15!2026"
	synthV1Encoded65   = "scrypt-v1-eyJuIjoxNjM4NCwiciI6OCwicCI6MSwic2FsdCI6Ik1UZ19SazFVVzJKcGNIZC1oWXlUbXFHb3I3YTl4TXZTMmVEbjd2WDhBd29SR0I4bUxUUTdRa2xRVjE1bGJITjZnWWlQbHAya3E3SzV3TWZPMWR6ajZ2RSIsImhhc2giOiJnV3FZOGhaSU9ndTl1YWd1NV9qQ1lSZnpYTGlVUkFDU1gwbUNVNTRGaEJJIn0"
	synthV1Pass65      = "SynthV1Salt65!2026"
	synthV1Hash31B64   = "rCEv1sd4owFTRUQ6OYTngJkJFqJQU8t0FWYk7OS31w"
	synthV1Hash33B64   = "rCEv1sd4owFTRUQ6OYTngJkJFqJQU8t0FWYk7OS311aL"
	synthV1WithV2Param = "scrypt-v1-eyJuIjozMjc2OCwiciI6OCwicCI6Mywic2FsdCI6IlVWaGZabTEwZTRLSmtKZWVwYXl6dWciLCJoYXNoIjoicXZzUWJrRFBTODZJQUNlYi1lVmRxb2wwdWx2dzhJYWpnUzhXLWo4ZE4xVSJ9"

	synthV2SaltB64   = "UVhfZm10e4KJkJeepayzug"
	synthV2HashB64   = "qvsQbkDPS86IACeb-eVdqol0ulvw8IajgS8W-j8dN1U"
	synthV2Encoded   = "scrypt-v2$32768$8$3$UVhfZm10e4KJkJeepayzug$qvsQbkDPS86IACeb-eVdqol0ulvw8IajgS8W-j8dN1U"
	synthV2PassASCII = "SynthV2!Pass2026"

	synthV2EncodedUTF8 = "scrypt-v2$32768$8$3$YWhvdn2Ei5KZoKeutbzDyg$_Xgv1FzrwbWgxeRtAIFYnFav0nFNUy5ESy4L_1osMJE"
	synthV2PassUTF8    = "\u661f\u5c7f\u6d4b\u8bd5\u5bc6\u7801-v2-2026"

	synthV2EncodedShort = "scrypt-v2$32768$8$3$cXh_ho2Um6KpsLe-xczT2g$jXV_9-z_0Of2E0EgINASV6rzqB0CbGYpiHg3VHlMo8k"
	synthV2PassShort    = "short-pw"

	synthV2EncodedEmpty = "scrypt-v2$32768$8$3$gYiPlp2kq7K5wMfO1dzj6g$BdqdNRuP0GWWX2peCniTJymwV284RdQi0B_hTusCW4k"

	synthV2EncodedSalt15 = "scrypt-v2$32768$8$3$UVhfZm10e4KJkJeepayz$y3no0ttG6pGxo53Cxlyt6JDTl8CrU2Ehq5IRsTySC64"
	synthV2EncodedSalt17 = "scrypt-v2$32768$8$3$UVhfZm10e4KJkJeepayzusE$6x5IYlVhe7-GEiTX_S16ayChFHgM01omlTBTcqQyubo"
	synthV2EncodedHash31 = "scrypt-v2$32768$8$3$UVhfZm10e4KJkJeepayzug$qvsQbkDPS86IACeb-eVdqol0ulvw8IajgS8W-j8dNw"
	synthV2EncodedHash33 = "scrypt-v2$32768$8$3$UVhfZm10e4KJkJeepayzug$qvsQbkDPS86IACeb-eVdqol0ulvw8IajgS8W-j8dN1Vh"
	synthV2WithV1Param   = "scrypt-v2$16384$8$1$ERgfJi00O0JJUFdeZWxzeg$OBhi7cGBX8Tja34OXkHatoYXrxzL6OmkcS8UJmSA2AI"
)

func encodeRawV1JSON(payload string) string {
	return scryptV1Prefix + base64.RawURLEncoding.EncodeToString([]byte(payload))
}

func encodeRawV1Bytes(payload []byte) string {
	return scryptV1Prefix + base64.RawURLEncoding.EncodeToString(payload)
}

func flipDecodedByte(t *testing.T, b64u string, index int) string {
	t.Helper()
	raw, err := base64.RawURLEncoding.Strict().DecodeString(b64u)
	if err != nil {
		t.Fatalf("decode %q: %v", b64u, err)
	}
	raw[index] ^= 0x01
	return base64.RawURLEncoding.EncodeToString(raw)
}

func toStdPaddedBase64(t *testing.T, b64u string) string {
	t.Helper()
	raw, err := base64.RawURLEncoding.Strict().DecodeString(b64u)
	if err != nil {
		t.Fatalf("decode %q: %v", b64u, err)
	}
	return base64.StdEncoding.EncodeToString(raw)
}

func toPaddedBase64URL(t *testing.T, b64u string) string {
	t.Helper()
	raw, err := base64.RawURLEncoding.Strict().DecodeString(b64u)
	if err != nil {
		t.Fatalf("decode %q: %v", b64u, err)
	}
	return base64.URLEncoding.EncodeToString(raw)
}

func setUnusedPaddingBit(t *testing.T, b64u string) string {
	t.Helper()
	const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
	if rem := len(b64u) % 4; rem != 2 && rem != 3 {
		t.Fatalf("base64url string %q (len %d) has no unused padding bits", b64u, len(b64u))
	}
	lastIdx := strings.IndexByte(alphabet, b64u[len(b64u)-1])
	if lastIdx < 0 {
		t.Fatalf("unexpected base64url char %q", b64u[len(b64u)-1])
	}
	mutated := b64u[:len(b64u)-1] + string(alphabet[lastIdx^1])
	origBytes, err := base64.RawURLEncoding.DecodeString(b64u)
	if err != nil {
		t.Fatalf("decode orig: %v", err)
	}
	mutBytes, err := base64.RawURLEncoding.DecodeString(mutated)
	if err != nil {
		t.Fatalf("decode mutated: %v", err)
	}
	if !bytes.Equal(origBytes, mutBytes) {
		t.Fatalf("expected mutated padding bit to decode identically")
	}
	return mutated
}

func TestVerifyLegacyPasswordScryptV1(t *testing.T) {
	cases := []struct {
		name     string
		password string
		encoded  string
		want     bool
	}{
		{name: "valid 20-byte salt ASCII", password: synthV1Pass20, encoded: synthV1Encoded20, want: true},
		{name: "valid 16-byte min salt UTF-8", password: synthV1Pass16UTF8, encoded: synthV1Encoded16UTF8, want: true},
		{name: "valid 64-byte max salt", password: synthV1Pass64, encoded: synthV1Encoded64, want: true},
		{name: "valid short password", password: synthV1PassShort, encoded: synthV1EncodedShort, want: true},
		{
			name:     "valid reordered keys with whitespace",
			password: synthV1Pass20,
			encoded:  encodeRawV1JSON(`{ "hash": "` + synthV1Hash20B64 + `", "salt": "` + synthV1Salt20B64 + `", "p": 1, "r": 8, "n": 16384 }`),
			want:     true,
		},
		{name: "wrong password", password: "WrongPassword!2026", encoded: synthV1Encoded20, want: false},
		{name: "empty password", password: "", encoded: synthV1Encoded20, want: false},
		{
			name:     "mutated digest bit",
			password: synthV1Pass20,
			encoded:  encodeRawV1JSON(`{"n":16384,"r":8,"p":1,"salt":"` + synthV1Salt20B64 + `","hash":"` + flipDecodedByte(t, synthV1Hash20B64, 31) + `"}`),
			want:     false,
		},
		{
			name:     "mutated salt bit",
			password: synthV1Pass20,
			encoded:  encodeRawV1JSON(`{"n":16384,"r":8,"p":1,"salt":"` + flipDecodedByte(t, synthV1Salt20B64, 0) + `","hash":"` + synthV1Hash20B64 + `"}`),
			want:     false,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := VerifyLegacyPassword(tc.password, tc.encoded); got != tc.want {
				t.Fatalf("VerifyLegacyPassword() = %v, want %v", got, tc.want)
			}
		})
	}
}

func TestVerifyLegacyPasswordScryptV2(t *testing.T) {
	cases := []struct {
		name     string
		password string
		encoded  string
		want     bool
	}{
		{name: "valid ASCII", password: synthV2PassASCII, encoded: synthV2Encoded, want: true},
		{name: "valid UTF-8", password: synthV2PassUTF8, encoded: synthV2EncodedUTF8, want: true},
		{name: "valid short password", password: synthV2PassShort, encoded: synthV2EncodedShort, want: true},
		{name: "valid empty password", password: "", encoded: synthV2EncodedEmpty, want: true},
		{name: "wrong password", password: "WrongPassword!2026", encoded: synthV2Encoded, want: false},
		{
			name:     "mutated digest bit",
			password: synthV2PassASCII,
			encoded:  "scrypt-v2$32768$8$3$" + synthV2SaltB64 + "$" + flipDecodedByte(t, synthV2HashB64, 0),
			want:     false,
		},
		{
			name:     "mutated salt bit",
			password: synthV2PassASCII,
			encoded:  "scrypt-v2$32768$8$3$" + flipDecodedByte(t, synthV2SaltB64, 15) + "$" + synthV2HashB64,
			want:     false,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := VerifyLegacyPassword(tc.password, tc.encoded); got != tc.want {
				t.Fatalf("VerifyLegacyPassword() = %v, want %v", got, tc.want)
			}
		})
	}
}

func TestVerifyLegacyPasswordRejectsMalformedV1(t *testing.T) {
	v1Body := synthV1Encoded20[len(scryptV1Prefix):]
	v1JSON := `{"n":16384,"r":8,"p":1,"salt":"` + synthV1Salt20B64 + `","hash":"` + synthV1Hash20B64 + `"}`
	escapedSalt := `\u00` + "41" + synthV1Salt20B64[1:]

	cases := []struct {
		name     string
		password string
		encoded  string
	}{
		{name: "salt too short authentic digest", password: synthV1Pass15, encoded: synthV1Encoded15},
		{name: "salt too long authentic digest", password: synthV1Pass65, encoded: synthV1Encoded65},
		{name: "hash 31 bytes authentic digest", password: synthV1Pass20, encoded: encodeRawV1JSON(`{"n":16384,"r":8,"p":1,"salt":"` + synthV1Salt20B64 + `","hash":"` + synthV1Hash31B64 + `"}`)},
		{name: "hash 33 bytes authentic digest", password: synthV1Pass20, encoded: encodeRawV1JSON(`{"n":16384,"r":8,"p":1,"salt":"` + synthV1Salt20B64 + `","hash":"` + synthV1Hash33B64 + `"}`)},
		{name: "v2 params in v1 envelope", password: synthV2PassASCII, encoded: synthV1WithV2Param},
		{name: "wrong n", password: synthV1Pass20, encoded: encodeRawV1JSON(`{"n":8192,"r":8,"p":1,"salt":"` + synthV1Salt20B64 + `","hash":"` + synthV1Hash20B64 + `"}`)},
		{name: "wrong r", password: synthV1Pass20, encoded: encodeRawV1JSON(`{"n":16384,"r":4,"p":1,"salt":"` + synthV1Salt20B64 + `","hash":"` + synthV1Hash20B64 + `"}`)},
		{name: "wrong p", password: synthV1Pass20, encoded: encodeRawV1JSON(`{"n":16384,"r":8,"p":2,"salt":"` + synthV1Salt20B64 + `","hash":"` + synthV1Hash20B64 + `"}`)},
		{name: "float n", password: synthV1Pass20, encoded: encodeRawV1JSON(`{"n":16384.0,"r":8,"p":1,"salt":"` + synthV1Salt20B64 + `","hash":"` + synthV1Hash20B64 + `"}`)},
		{name: "scientific n", password: synthV1Pass20, encoded: encodeRawV1JSON(`{"n":1.6384e4,"r":8,"p":1,"salt":"` + synthV1Salt20B64 + `","hash":"` + synthV1Hash20B64 + `"}`)},
		{name: "string n", password: synthV1Pass20, encoded: encodeRawV1JSON(`{"n":"16384","r":8,"p":1,"salt":"` + synthV1Salt20B64 + `","hash":"` + synthV1Hash20B64 + `"}`)},
		{name: "float r", password: synthV1Pass20, encoded: encodeRawV1JSON(`{"n":16384,"r":8.0,"p":1,"salt":"` + synthV1Salt20B64 + `","hash":"` + synthV1Hash20B64 + `"}`)},
		{name: "bool p", password: synthV1Pass20, encoded: encodeRawV1JSON(`{"n":16384,"r":8,"p":true,"salt":"` + synthV1Salt20B64 + `","hash":"` + synthV1Hash20B64 + `"}`)},
		{name: "missing n", password: synthV1Pass20, encoded: encodeRawV1JSON(`{"r":8,"p":1,"salt":"` + synthV1Salt20B64 + `","hash":"` + synthV1Hash20B64 + `"}`)},
		{name: "missing r", password: synthV1Pass20, encoded: encodeRawV1JSON(`{"n":16384,"p":1,"salt":"` + synthV1Salt20B64 + `","hash":"` + synthV1Hash20B64 + `"}`)},
		{name: "missing p", password: synthV1Pass20, encoded: encodeRawV1JSON(`{"n":16384,"r":8,"salt":"` + synthV1Salt20B64 + `","hash":"` + synthV1Hash20B64 + `"}`)},
		{name: "missing salt", password: synthV1Pass20, encoded: encodeRawV1JSON(`{"n":16384,"r":8,"p":1,"hash":"` + synthV1Hash20B64 + `"}`)},
		{name: "missing hash", password: synthV1Pass20, encoded: encodeRawV1JSON(`{"n":16384,"r":8,"p":1,"salt":"` + synthV1Salt20B64 + `"}`)},
		{name: "duplicate key", password: synthV1Pass20, encoded: encodeRawV1JSON(`{"n":16384,"n":16384,"r":8,"p":1,"salt":"` + synthV1Salt20B64 + `","hash":"` + synthV1Hash20B64 + `"}`)},
		{name: "case mismatched keys", password: synthV1Pass20, encoded: encodeRawV1JSON(`{"N":16384,"R":8,"P":1,"SALT":"` + synthV1Salt20B64 + `","HASH":"` + synthV1Hash20B64 + `"}`)},
		{name: "unknown extra field", password: synthV1Pass20, encoded: encodeRawV1JSON(`{"n":16384,"r":8,"p":1,"salt":"` + synthV1Salt20B64 + `","hash":"` + synthV1Hash20B64 + `","extra":1}`)},
		{name: "null salt", password: synthV1Pass20, encoded: encodeRawV1JSON(`{"n":16384,"r":8,"p":1,"salt":null,"hash":"` + synthV1Hash20B64 + `"}`)},
		{name: "empty hash", password: synthV1Pass20, encoded: encodeRawV1JSON(`{"n":16384,"r":8,"p":1,"salt":"` + synthV1Salt20B64 + `","hash":""}`)},
		{name: "escaped salt string", password: synthV1Pass20, encoded: encodeRawV1JSON(`{"n":16384,"r":8,"p":1,"salt":"` + escapedSalt + `","hash":"` + synthV1Hash20B64 + `"}`)},
		{name: "json array", password: synthV1Pass20, encoded: encodeRawV1JSON(`[]`)},
		{name: "json null", password: synthV1Pass20, encoded: encodeRawV1JSON(`null`)},
		{name: "trailing comma", password: synthV1Pass20, encoded: encodeRawV1JSON(`{"n":16384,"r":8,"p":1,"salt":"` + synthV1Salt20B64 + `","hash":"` + synthV1Hash20B64 + `",}`)},
		{name: "trailing object", password: synthV1Pass20, encoded: encodeRawV1JSON(v1JSON + `{}`)},
		{name: "trailing junk", password: synthV1Pass20, encoded: encodeRawV1JSON(v1JSON + `x`)},
		{name: "truncated json", password: synthV1Pass20, encoded: encodeRawV1JSON(v1JSON[:len(v1JSON)-2])},
		{name: "utf8 bom prefix", password: synthV1Pass20, encoded: encodeRawV1Bytes(append([]byte{0xEF, 0xBB, 0xBF}, []byte(v1JSON)...))},
		{name: "invalid utf8 payload", password: synthV1Pass20, encoded: encodeRawV1Bytes([]byte{0xff, 0xfe, '{', '}'})},
		{name: "empty body", password: synthV1Pass20, encoded: scryptV1Prefix},
		{name: "padded outer base64url", password: synthV1Pass20, encoded: scryptV1Prefix + toPaddedBase64URL(t, v1Body)},
		{name: "standard outer base64", password: synthV1Pass20, encoded: scryptV1Prefix + toStdPaddedBase64(t, v1Body)},
		{name: "newline in outer base64url", password: synthV1Pass20, encoded: scryptV1Prefix + v1Body[:10] + "\n" + v1Body[10:]},
		{name: "cr in outer base64url", password: synthV1Pass20, encoded: scryptV1Prefix + v1Body[:10] + "\r" + v1Body[10:]},
		{name: "space in outer base64url", password: synthV1Pass20, encoded: scryptV1Prefix + v1Body[:10] + " " + v1Body[10:]},
		{name: "non-canonical outer padding bit", password: synthV1Pass20, encoded: scryptV1Prefix + setUnusedPaddingBit(t, v1Body)},
		{name: "oversized payload", password: synthV1Pass20, encoded: encodeRawV1Bytes(bytes.Repeat([]byte("a"), scryptV1MaxPayloadBytes+1))},
		{name: "padded inner salt", password: synthV1Pass20, encoded: encodeRawV1JSON(`{"n":16384,"r":8,"p":1,"salt":"` + toPaddedBase64URL(t, synthV1Salt20B64) + `","hash":"` + synthV1Hash20B64 + `"}`)},
		{name: "standard base64 inner hash", password: synthV1Pass20, encoded: encodeRawV1JSON(`{"n":16384,"r":8,"p":1,"salt":"` + synthV1Salt20B64 + `","hash":"` + toStdPaddedBase64(t, synthV1Hash20B64) + `"}`)},
		{name: "newline in inner hash", password: synthV1Pass20, encoded: encodeRawV1JSON(`{"n":16384,"r":8,"p":1,"salt":"` + synthV1Salt20B64 + `","hash":"` + synthV1Hash20B64[:10] + `\n` + synthV1Hash20B64[10:] + `"}`)},
		{name: "non-canonical inner salt padding bit", password: synthV1Pass20, encoded: encodeRawV1JSON(`{"n":16384,"r":8,"p":1,"salt":"` + setUnusedPaddingBit(t, synthV1Salt20B64) + `","hash":"` + synthV1Hash20B64 + `"}`)},
		{name: "non-canonical inner hash padding bit", password: synthV1Pass20, encoded: encodeRawV1JSON(`{"n":16384,"r":8,"p":1,"salt":"` + synthV1Salt20B64 + `","hash":"` + setUnusedPaddingBit(t, synthV1Hash20B64) + `"}`)},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if VerifyLegacyPassword(tc.password, tc.encoded) {
				t.Fatalf("expected malformed scrypt-v1 case %q to be rejected", tc.name)
			}
		})
	}
}

func TestVerifyLegacyPasswordRejectsMalformedV2(t *testing.T) {
	cases := []struct {
		name     string
		password string
		encoded  string
	}{
		{name: "salt 15 bytes authentic digest", password: synthV2PassASCII, encoded: synthV2EncodedSalt15},
		{name: "salt 17 bytes authentic digest", password: synthV2PassASCII, encoded: synthV2EncodedSalt17},
		{name: "hash 31 bytes authentic digest", password: synthV2PassASCII, encoded: synthV2EncodedHash31},
		{name: "hash 33 bytes authentic digest", password: synthV2PassASCII, encoded: synthV2EncodedHash33},
		{name: "v1 params in v2 envelope", password: synthV1Pass16UTF8, encoded: synthV2WithV1Param},
		{name: "wrong n", password: synthV2PassASCII, encoded: "scrypt-v2$16384$8$3$" + synthV2SaltB64 + "$" + synthV2HashB64},
		{name: "wrong r", password: synthV2PassASCII, encoded: "scrypt-v2$32768$4$3$" + synthV2SaltB64 + "$" + synthV2HashB64},
		{name: "wrong p", password: synthV2PassASCII, encoded: "scrypt-v2$32768$8$1$" + synthV2SaltB64 + "$" + synthV2HashB64},
		{name: "leading zero n", password: synthV2PassASCII, encoded: "scrypt-v2$032768$8$3$" + synthV2SaltB64 + "$" + synthV2HashB64},
		{name: "plus sign p", password: synthV2PassASCII, encoded: "scrypt-v2$32768$8$+3$" + synthV2SaltB64 + "$" + synthV2HashB64},
		{name: "extra segment", password: synthV2PassASCII, encoded: synthV2Encoded + "$extra"},
		{name: "trailing dollar", password: synthV2PassASCII, encoded: synthV2Encoded + "$"},
		{name: "missing hash segment", password: synthV2PassASCII, encoded: "scrypt-v2$32768$8$3$" + synthV2SaltB64},
		{name: "empty salt", password: synthV2PassASCII, encoded: "scrypt-v2$32768$8$3$$" + synthV2HashB64},
		{name: "padded salt", password: synthV2PassASCII, encoded: "scrypt-v2$32768$8$3$" + toPaddedBase64URL(t, synthV2SaltB64) + "$" + synthV2HashB64},
		{name: "padded hash", password: synthV2PassASCII, encoded: "scrypt-v2$32768$8$3$" + synthV2SaltB64 + "$" + toPaddedBase64URL(t, synthV2HashB64)},
		{name: "standard base64 hash", password: synthV2PassASCII, encoded: "scrypt-v2$32768$8$3$" + synthV2SaltB64 + "$" + toStdPaddedBase64(t, synthV2HashB64)},
		{name: "newline in hash", password: synthV2PassASCII, encoded: "scrypt-v2$32768$8$3$" + synthV2SaltB64 + "$" + synthV2HashB64[:10] + "\n" + synthV2HashB64[10:]},
		{name: "space in salt", password: synthV2PassASCII, encoded: "scrypt-v2$32768$8$3$" + synthV2SaltB64[:5] + " " + synthV2SaltB64[6:] + "$" + synthV2HashB64},
		{name: "non-canonical salt padding bit", password: synthV2PassASCII, encoded: "scrypt-v2$32768$8$3$" + setUnusedPaddingBit(t, synthV2SaltB64) + "$" + synthV2HashB64},
		{name: "non-canonical hash padding bit", password: synthV2PassASCII, encoded: "scrypt-v2$32768$8$3$" + synthV2SaltB64 + "$" + setUnusedPaddingBit(t, synthV2HashB64)},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if VerifyLegacyPassword(tc.password, tc.encoded) {
				t.Fatalf("expected malformed scrypt-v2 case %q to be rejected", tc.name)
			}
		})
	}
}

func TestVerifyLegacyPasswordRejectsUnsupportedFormats(t *testing.T) {
	cases := []struct {
		name     string
		password string
		encoded  string
	}{
		{name: "empty encoded", password: synthV2PassASCII, encoded: ""},
		{name: "leading space v1", password: synthV1Pass20, encoded: " " + synthV1Encoded20},
		{name: "trailing space v1", password: synthV1Pass20, encoded: synthV1Encoded20 + " "},
		{name: "leading space v2", password: synthV2PassASCII, encoded: " " + synthV2Encoded},
		{name: "trailing newline v2", password: synthV2PassASCII, encoded: synthV2Encoded + "\n"},
		{name: "wrong v1 delimiter", password: synthV1Pass20, encoded: "scrypt-v1$" + synthV1Encoded20[len(scryptV1Prefix):]},
		{name: "wrong v2 delimiter", password: synthV2PassASCII, encoded: "scrypt-v2-" + synthV2Encoded[len(scryptV2Prefix):]},
		{name: "uppercase prefix", password: synthV2PassASCII, encoded: "SCRYPT-V2$32768$8$3$" + synthV2SaltB64 + "$" + synthV2HashB64},
		{name: "unknown v3", password: synthV2PassASCII, encoded: "scrypt-v3$32768$8$3$" + synthV2SaltB64 + "$" + synthV2HashB64},
		{name: "pbkdf2 rejected", password: synthV2PassASCII, encoded: "pbkdf2-sha256$310000$" + synthV2SaltB64 + "$" + synthV2HashB64},
		{name: "argon2id rejected", password: synthV2PassASCII, encoded: "$argon2id$v=19$m=65536,t=3,p=2$" + synthV2SaltB64 + "$" + synthV2HashB64},
		{name: "plaintext rejected", password: synthV2PassASCII, encoded: synthV2PassASCII},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if VerifyLegacyPassword(tc.password, tc.encoded) {
				t.Fatalf("expected unsupported case %q to be rejected", tc.name)
			}
		})
	}
}
