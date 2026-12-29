package guomi

import (
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"math"
	"testing"
)

func TestSM3Vector(t *testing.T) {
	got := SM3Hex([]byte("abc"))
	want := "66c7f0f462eeedd9d1f2d46bdc10e4e24167c4875cf2f7a2297da02b8f4ba8e0"
	if got != want {
		t.Fatalf("SM3(abc) = %s, want %s", got, want)
	}
}

func TestSM2AndSM4EnvelopeRoundtrip(t *testing.T) {
	priv, pub, err := SM2GenerateKeyPair()
	if err != nil {
		t.Fatal(err)
	}
	fp, err := SM2Fingerprint(pub)
	if err != nil {
		t.Fatal(err)
	}
	dek := []byte("0123456789abcdef")
	wrap, err := SM2Encrypt(pub, dek)
	if err != nil {
		t.Fatal(err)
	}
	payload := DocPayload{Title: "Private title", Summary: "Summary", Tags: []string{"vault"}, ContentMarkdown: "Secret Markdown"}
	plain, _ := json.Marshal(payload)
	kid := "sm2-test"
	iv, ct, tag, err := SM4EncryptAuth(dek, plain, envelopeAAD("xingyu-doc-e2ee/v1", kid))
	if err != nil {
		t.Fatal(err)
	}
	env := DocEnvelope{
		V: 1, Type: "xingyu-doc-e2ee", Suite: SuiteID, KID: kid,
		IV: hex.EncodeToString(iv), Tag: hex.EncodeToString(tag),
		CT:         base64.StdEncoding.EncodeToString(ct),
		Recipients: []Recipient{{KID: kid, FP: fp, Alg: "SM2", Wrap: base64.StdEncoding.EncodeToString(wrap)}},
	}
	raw, _ := json.Marshal(env)
	opened, err := OpenDocEnvelope(string(raw), priv)
	if err != nil {
		t.Fatal(err)
	}
	if opened.Title != "Private title" || opened.ContentMarkdown != "Secret Markdown" {
		t.Fatalf("unexpected opened payload: %+v", opened)
	}

	_, sealedJSON, err := SealDocEnvelope(payload, "sm2-test", pub, "")
	if err != nil {
		t.Fatal(err)
	}
	reopened, err := OpenDocEnvelope(sealedJSON, priv)
	if err != nil {
		t.Fatal(err)
	}
	if reopened.ContentMarkdown != "Secret Markdown" {
		t.Fatalf("SealDocEnvelope roundtrip failed: %+v", reopened)
	}

	_, vaultJSON, err := SealVaultEnvelope(VaultPayload{Title: "Prod DB", Username: "root", Password: "secret"}, "sm2-test", pub, "ops", "credentials")
	if err != nil {
		t.Fatal(err)
	}
	md := "Before\n" + "```" + "xingyu-vault\n" + vaultJSON + "\n" + "```"
	unwrapped, cnt := DecryptMarkdownVaults(md, priv)
	if cnt != 1 || !containsSubstr(unwrapped, "secret") {
		t.Fatalf("DecryptMarkdownVaults failed (cnt=%d): %s", cnt, unwrapped)
	}

	_, inlineJSON, err := SealVaultEnvelope(VaultPayload{Title: "API Key", Notes: "sk-inline-test-999"}, "sm2-test", pub, "ops", "text")
	if err != nil {
		t.Fatal(err)
	}
	inlineMD := "\u5bc6\u94a5：`xyv1:" + base64.RawURLEncoding.EncodeToString([]byte(inlineJSON)) + "`，\u4e0d\u8981\u6cc4\u9732"
	unwrappedInline, cntInline := DecryptMarkdownVaults(inlineMD, priv)
	if cntInline != 1 || unwrappedInline != "\u5bc6\u94a5：sk-inline-test-999，\u4e0d\u8981\u6cc4\u9732" {
		t.Fatalf("inline DecryptMarkdownVaults failed (cnt=%d): %s", cntInline, unwrappedInline)
	}
}

func containsSubstr(s, sub string) bool {
	return len(s) >= len(sub) && func() bool {
		for i := 0; i <= len(s)-len(sub); i++ {
			if s[i:i+len(sub)] == sub {
				return true
			}
		}
		return false
	}()
}

func TestBlindTokensAndOrthogonalVector(t *testing.T) {
	priv, _, err := SM2GenerateKeyPair()
	if err != nil {
		t.Fatal(err)
	}
	seed, err := DeriveSearchSeedHex(priv)
	if err != nil {
		t.Fatal(err)
	}
	toks, err := BuildBlindSearchTokens(seed, "Database password XingyuSecret", 256)
	if err != nil {
		t.Fatal(err)
	}
	if len(toks) == 0 {
		t.Fatal("expected non-empty blind tokens")
	}

	dim := 1536
	u := make([]float32, dim)
	v := make([]float32, dim)
	var nu, nv float64
	for i := 0; i < dim; i++ {
		u[i] = float32(math.Sin(float64(i) * 0.13))
		v[i] = float32(math.Cos(float64(i) * 0.07))
		nu += float64(u[i] * u[i])
		nv += float64(v[i] * v[i])
	}
	su, sv := float32(math.Sqrt(nu)), float32(math.Sqrt(nv))
	for i := 0; i < dim; i++ {
		u[i] /= su
		v[i] /= sv
	}
	var rawCos float64
	for i := 0; i < dim; i++ {
		rawCos += float64(u[i] * v[i])
	}
	qu, err := TransformOrthogonalVector(seed, u)
	if err != nil {
		t.Fatal(err)
	}
	qv, err := TransformOrthogonalVector(seed, v)
	if err != nil {
		t.Fatal(err)
	}
	var blindCos float64
	for i := 0; i < dim; i++ {
		blindCos += float64(qu[i] * qv[i])
	}
	if math.Abs(rawCos-blindCos) > 1e-4 {
		t.Fatalf("cosine mismatch: raw=%v blind=%v", rawCos, blindCos)
	}
}
