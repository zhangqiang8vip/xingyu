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
	payload := DocPayload{Title: "私密标题", Summary: "摘要", Tags: []string{"vault"}, ContentMarkdown: "Secret Markdown"}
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
	if opened.Title != "私密标题" || opened.ContentMarkdown != "Secret Markdown" {
		t.Fatalf("unexpected opened payload: %+v", opened)
	}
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
	toks, err := BuildBlindSearchTokens(seed, "数据库连接密码 XingyuSecret", 256)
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
