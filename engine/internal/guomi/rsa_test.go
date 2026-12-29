package guomi

import (
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/base64"
	"encoding/pem"
	"math"
	"strings"
	"testing"
)

func TestRSADocChunkVaultRoundTrip(t *testing.T) {
	privPEM, pubPEM, err := RSAGenerateKeyPair(2048)
	if err != nil {
		t.Fatalf("RSAGenerateKeyPair: %v", err)
	}
	otherPriv, _, err := RSAGenerateKeyPair(2048)
	if err != nil {
		t.Fatalf("RSAGenerateKeyPair other: %v", err)
	}
	sm2Priv, _, err := SM2GenerateKeyPair()
	if err != nil {
		t.Fatalf("SM2GenerateKeyPair: %v", err)
	}

	// Verify PKCS#1/base64/escaped-newline normalization
	b64Priv := "base64:" + base64.StdEncoding.EncodeToString([]byte(privPEM))
	escapedPriv := strings.ReplaceAll(privPEM, "\n", `\n`)
	info1, err := ResolvePrivateKeyInfo(b64Priv)
	if err != nil || info1.Suite != RSASuiteID {
		t.Fatalf("ResolvePrivateKeyInfo(base64) failed: %v %+v", err, info1)
	}
	info2, err := ResolvePrivateKeyInfo(escapedPriv)
	if err != nil || info2.Fingerprint != info1.Fingerprint {
		t.Fatalf("ResolvePrivateKeyInfo(escaped) mismatch: %v %+v", err, info2)
	}

	// Document envelope round trip
	env, rawDoc, err := SealDocEnvelope(DocPayload{
		Title:           "International Spec",
		Summary:         "Top secret summary",
		Tags:            []string{"rsa", "aes"},
		ContentMarkdown: "Confidential body text",
	}, "", pubPEM, "Masked RSA Doc")
	if err != nil {
		t.Fatalf("SealDocEnvelope(RSA): %v", err)
	}
	if env.Suite != RSASuiteID || !strings.HasPrefix(env.KID, "rsa-") || env.Recipients[0].Alg != RSAAlgLabel {
		t.Fatalf("unexpected RSA doc envelope metadata: %+v", env)
	}
	opened, err := OpenDocEnvelope(rawDoc, privPEM)
	if err != nil {
		t.Fatalf("OpenDocEnvelope(RSA): %v", err)
	}
	if opened.Title != "International Spec" || opened.ContentMarkdown != "Confidential body text" {
		t.Fatalf("unexpected opened payload: %+v", opened)
	}
	// Wrong RSA key and cross-suite SM2 key must fail closed
	if _, err := OpenDocEnvelope(rawDoc, otherPriv); err == nil {
		t.Fatal("expected error with wrong RSA private key")
	}
	if _, err := OpenDocEnvelope(rawDoc, sm2Priv); err == nil {
		t.Fatal("expected error with SM2 key on RSA envelope")
	}
	// Tampered ciphertext must fail GCM authentication
	tampered := strings.Replace(rawDoc, env.CT, base64.StdEncoding.EncodeToString([]byte("tampered-bytes!!")), 1)
	if _, err := OpenDocEnvelope(tampered, privPEM); err == nil {
		t.Fatal("expected GCM authentication error on tampered ciphertext")
	}

	// Chunk envelope round trip
	rawChunk, err := SealChunkEnvelope(ChunkPayload{
		Title:   "International Spec",
		ASTPath: "Section 1",
		Snippet: "Encrypted chunk snippet",
	}, env.KID, pubPEM)
	if err != nil {
		t.Fatalf("SealChunkEnvelope(RSA): %v", err)
	}
	chunkOut, err := OpenChunkEnvelope(rawChunk, b64Priv)
	if err != nil || chunkOut.Snippet != "Encrypted chunk snippet" {
		t.Fatalf("OpenChunkEnvelope(RSA) failed: %v %+v", err, chunkOut)
	}

	// Inline vault markdown reveal
	_, rawVault, err := SealVaultEnvelope(VaultPayload{Title: "DB Cred", Password: "s3cr3t-password"}, env.KID, pubPEM, "prod", "block")
	if err != nil {
		t.Fatalf("SealVaultEnvelope(RSA): %v", err)
	}
	md := "Before\n```xingyu-vault\n" + rawVault + "\n```\nAfter"
	revealed, cnt := DecryptMarkdownVaults(md, privPEM)
	if cnt != 1 || !strings.Contains(revealed, "s3cr3t-password") {
		t.Fatalf("DecryptMarkdownVaults(RSA) failed: cnt=%d out=%q", cnt, revealed)
	}
}

func TestRSARejectsWeakKeysAndSuiteMismatch(t *testing.T) {
	weakKey, err := rsa.GenerateKey(rand.Reader, 1024)
	if err != nil {
		t.Fatalf("rsa.GenerateKey(1024): %v", err)
	}
	weakPubDER, _ := x509.MarshalPKIXPublicKey(&weakKey.PublicKey)
	weakPubPEM := string(pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: weakPubDER}))
	if _, _, err := ParseRSAPublic(weakPubPEM); err == nil {
		t.Fatal("expected rejection for 1024-bit RSA public key")
	}
	weakPrivDER := x509.MarshalPKCS1PrivateKey(weakKey)
	weakPrivPEM := string(pem.EncodeToMemory(&pem.Block{Type: "RSA PRIVATE KEY", Bytes: weakPrivDER}))
	if _, _, err := ParseRSAPrivate(weakPrivPEM); err == nil {
		t.Fatal("expected rejection for 1024-bit RSA private key")
	}
	// Mismatched recipient Alg must be rejected by ParseDocEnvelope
	_, pubPEM, err := RSAGenerateKeyPair(2048)
	if err != nil {
		t.Fatal(err)
	}
	_, rawDoc, err := SealDocEnvelope(DocPayload{Title: "t", ContentMarkdown: "c"}, "", pubPEM, "m")
	if err != nil {
		t.Fatal(err)
	}
	badAlg := strings.Replace(rawDoc, `"alg":"RSA-OAEP-SHA256"`, `"alg":"SM2"`, 1)
	if _, err := ParseDocEnvelope(badAlg); err == nil {
		t.Fatal("expected rejection when recipient alg mismatches suite")
	}
}

func TestRSABlindIndexAndPassphraseBackup(t *testing.T) {
	privPEM, _, err := RSAGenerateKeyPair(2048)
	if err != nil {
		t.Fatal(err)
	}
	suite, seed, err := DeriveSearchSeedForKey(privPEM)
	if err != nil || suite != RSASuiteID {
		t.Fatalf("DeriveSearchSeedForKey failed: %v suite=%s", err, suite)
	}
	toks1, err := BuildBlindSearchTokensForSuite(suite, seed, "Deployment port 8080", 32)
	if err != nil || !strings.Contains(toks1, "bt_") {
		t.Fatalf("BuildBlindSearchTokensForSuite failed: %v %q", err, toks1)
	}
	toks2, err := BuildBlindSearchTokensForSuite(suite, seed, "deployment PORT 8080", 32)
	if err != nil || toks1 != toks2 {
		t.Fatalf("blind tokens must be deterministic and case-insensitive: %q vs %q", toks1, toks2)
	}

	u := []float32{0.6, 0.8, 0.1, -0.3, 0.5, -0.2, 0.4, 0.7}
	v := []float32{0.2, 0.9, -0.4, 0.3, 0.1, 0.6, -0.2, 0.5}
	qu, err := TransformOrthogonalVectorForSuite(suite, seed, u)
	if err != nil {
		t.Fatal(err)
	}
	qv, err := TransformOrthogonalVectorForSuite(suite, seed, v)
	if err != nil {
		t.Fatal(err)
	}
	var origDot, transDot float64
	for i := range u {
		origDot += float64(u[i] * v[i])
		transDot += float64(qu[i] * qv[i])
	}
	if math.Abs(origDot-transDot) > 1e-4 {
		t.Fatalf("orthogonal transform broke inner product: orig=%f trans=%f", origDot, transDot)
	}

	backup, err := EncryptKeyBackupAESGCM("strong-pass-123", []byte(privPEM))
	if err != nil {
		t.Fatalf("EncryptKeyBackupAESGCM: %v", err)
	}
	recovered, err := DecryptKeyBackupAESGCM("strong-pass-123", backup)
	if err != nil || string(recovered) != privPEM {
		t.Fatalf("DecryptKeyBackupAESGCM mismatch: %v", err)
	}
	if _, err := DecryptKeyBackupAESGCM("wrong-pass-456", backup); err == nil {
		t.Fatal("expected error with wrong backup passphrase")
	}
}
