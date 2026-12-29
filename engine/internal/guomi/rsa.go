package guomi

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/pem"
	"errors"
	"fmt"
	"strings"
)

const (
	// RSASuiteID identifies the international hybrid E2EE envelope suite.
	RSASuiteID = "RSA-OAEP-SHA256-AES-256-GCM"
	// RSAAlgLabel identifies the asymmetric recipient key-wrap algorithm.
	RSAAlgLabel = "RSA-OAEP-SHA256"

	RSAMinKeyBits    = 2048
	RSADefaultBits   = 2048
	AES256KeyBytes   = 32
	AESGCMNonceBytes = 12
	AESGCMTagBytes   = 16
	PBKDF2Iterations = 120000
)

var (
	rsaSearchSeedLabel = []byte("XINGYU-E2EE-RSA-SEARCH-SEED-v1")
	rsaOrthoRoundLabel = []byte("XINGYU-E2EE-RSA-ORTHO-v1")
)

// RSAGenerateKeyPair generates an RSA key pair (minimum 2048 bits) and returns
// canonical PKCS#8 private PEM and PKIX SPKI public PEM strings.
func RSAGenerateKeyPair(bits int) (privPEM, pubPEM string, err error) {
	if bits == 0 {
		bits = RSADefaultBits
	}
	if bits < RSAMinKeyBits {
		return "", "", fmt.Errorf("RSA key size must be at least %d bits", RSAMinKeyBits)
	}
	priv, err := rsa.GenerateKey(rand.Reader, bits)
	if err != nil {
		return "", "", err
	}
	privDER, err := x509.MarshalPKCS8PrivateKey(priv)
	if err != nil {
		return "", "", err
	}
	pubDER, err := x509.MarshalPKIXPublicKey(&priv.PublicKey)
	if err != nil {
		return "", "", err
	}
	privPEM = string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: privDER}))
	pubPEM = string(pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: pubDER}))
	return privPEM, pubPEM, nil
}

// NormalizePEMInput trims whitespace and accepts escaped literal "\n" sequences
// or "base64:"-encoded PEM values so keys survive HTTP headers and env vars.
func NormalizePEMInput(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	if strings.HasPrefix(strings.ToLower(s), "base64:") {
		if b, err := base64.StdEncoding.DecodeString(strings.TrimSpace(s[7:])); err == nil {
			s = strings.TrimSpace(string(b))
		} else if b, err := base64.RawStdEncoding.DecodeString(strings.TrimSpace(s[7:])); err == nil {
			s = strings.TrimSpace(string(b))
		}
	}
	if !strings.Contains(s, "\n") && strings.Contains(s, `\n`) {
		s = strings.ReplaceAll(s, `\n`, "\n")
	}
	return strings.TrimSpace(s)
}

// ParseRSAPublic parses a PKIX or PKCS#1 RSA public key PEM (minimum 2048 bits)
// and returns the parsed key plus its canonical PKIX PEM representation.
func ParseRSAPublic(raw string) (*rsa.PublicKey, string, error) {
	norm := NormalizePEMInput(raw)
	if !strings.Contains(norm, "BEGIN ") {
		return nil, "", errors.New("RSA public key must be PEM-encoded")
	}
	block, _ := pem.Decode([]byte(norm))
	if block == nil {
		return nil, "", errors.New("invalid RSA public key PEM")
	}
	var pub *rsa.PublicKey
	switch block.Type {
	case "PUBLIC KEY":
		parsed, err := x509.ParsePKIXPublicKey(block.Bytes)
		if err != nil {
			return nil, "", fmt.Errorf("invalid PKIX public key: %w", err)
		}
		var ok bool
		pub, ok = parsed.(*rsa.PublicKey)
		if !ok {
			return nil, "", errors.New("public key is not RSA")
		}
	case "RSA PUBLIC KEY":
		parsed, err := x509.ParsePKCS1PublicKey(block.Bytes)
		if err != nil {
			return nil, "", fmt.Errorf("invalid PKCS#1 public key: %w", err)
		}
		pub = parsed
	default:
		return nil, "", fmt.Errorf("unsupported RSA public key PEM type: %s", block.Type)
	}
	if pub.N.BitLen() < RSAMinKeyBits {
		return nil, "", fmt.Errorf("RSA key size %d is below minimum %d bits", pub.N.BitLen(), RSAMinKeyBits)
	}
	spkiDER, err := x509.MarshalPKIXPublicKey(pub)
	if err != nil {
		return nil, "", err
	}
	canonPEM := string(pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: spkiDER}))
	return pub, canonPEM, nil
}

// ParseRSAPrivate parses a PKCS#8 or PKCS#1 RSA private key PEM (minimum 2048 bits)
// and returns the parsed key plus its canonical PKCS#8 PEM representation.
func ParseRSAPrivate(raw string) (*rsa.PrivateKey, string, error) {
	norm := NormalizePEMInput(raw)
	if !strings.Contains(norm, "BEGIN ") {
		return nil, "", errors.New("RSA private key must be PEM-encoded")
	}
	block, _ := pem.Decode([]byte(norm))
	if block == nil {
		return nil, "", errors.New("invalid RSA private key PEM")
	}
	var priv *rsa.PrivateKey
	switch block.Type {
	case "PRIVATE KEY":
		parsed, err := x509.ParsePKCS8PrivateKey(block.Bytes)
		if err != nil {
			return nil, "", fmt.Errorf("invalid PKCS#8 private key: %w", err)
		}
		var ok bool
		priv, ok = parsed.(*rsa.PrivateKey)
		if !ok {
			return nil, "", errors.New("private key is not RSA")
		}
	case "RSA PRIVATE KEY":
		parsed, err := x509.ParsePKCS1PrivateKey(block.Bytes)
		if err != nil {
			return nil, "", fmt.Errorf("invalid PKCS#1 private key: %w", err)
		}
		priv = parsed
	default:
		return nil, "", fmt.Errorf("unsupported RSA private key PEM type: %s", block.Type)
	}
	if priv.N.BitLen() < RSAMinKeyBits {
		return nil, "", fmt.Errorf("RSA key size %d is below minimum %d bits", priv.N.BitLen(), RSAMinKeyBits)
	}
	if err := priv.Validate(); err != nil {
		return nil, "", fmt.Errorf("invalid RSA private key: %w", err)
	}
	pkcs8DER, err := x509.MarshalPKCS8PrivateKey(priv)
	if err != nil {
		return nil, "", err
	}
	canonPEM := string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: pkcs8DER}))
	return priv, canonPEM, nil
}

// RSAPublicFromPrivate derives the canonical PKIX public key PEM from an RSA private key PEM.
func RSAPublicFromPrivate(privRaw string) (string, error) {
	priv, _, err := ParseRSAPrivate(privRaw)
	if err != nil {
		return "", err
	}
	spkiDER, err := x509.MarshalPKIXPublicKey(&priv.PublicKey)
	if err != nil {
		return "", err
	}
	return string(pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: spkiDER})), nil
}

// RSAFingerprint returns the SHA-256 hex fingerprint of the canonical SPKI DER bytes.
func RSAFingerprint(pubRaw string) (string, error) {
	pub, _, err := ParseRSAPublic(pubRaw)
	if err != nil {
		return "", err
	}
	spkiDER, err := x509.MarshalPKIXPublicKey(pub)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(spkiDER)
	return hex.EncodeToString(sum[:]), nil
}

// RSAEncrypt wraps a DEK using RSA-OAEP with SHA-256.
func RSAEncrypt(pubRaw string, data []byte) ([]byte, error) {
	pub, _, err := ParseRSAPublic(pubRaw)
	if err != nil {
		return nil, err
	}
	return rsa.EncryptOAEP(sha256.New(), rand.Reader, pub, data, nil)
}

// RSADecrypt unwraps a DEK using RSA-OAEP with SHA-256.
func RSADecrypt(privRaw string, ct []byte) ([]byte, error) {
	priv, _, err := ParseRSAPrivate(privRaw)
	if err != nil {
		return nil, err
	}
	return rsa.DecryptOAEP(sha256.New(), rand.Reader, priv, ct, nil)
}

// AESGCMEncryptAuth encrypts plaintext with AES-256-GCM and splits the 16-byte tag
// to match the envelope JSON wire shape (iv, ct, tag).
func AESGCMEncryptAuth(key, plaintext, aad []byte) (iv, ct, tag []byte, err error) {
	if len(key) != AES256KeyBytes {
		return nil, nil, nil, fmt.Errorf("AES-256 key must be %d bytes", AES256KeyBytes)
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, nil, nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, nil, nil, err
	}
	iv = make([]byte, AESGCMNonceBytes)
	if _, err := rand.Read(iv); err != nil {
		return nil, nil, nil, err
	}
	sealed := gcm.Seal(nil, iv, plaintext, aad)
	split := len(sealed) - AESGCMTagBytes
	return iv, sealed[:split], sealed[split:], nil
}

// AESGCMDecryptAuth authenticates and decrypts AES-256-GCM ciphertext with separated tag.
func AESGCMDecryptAuth(key, iv, ct, tag, aad []byte) ([]byte, error) {
	if len(key) != AES256KeyBytes {
		return nil, fmt.Errorf("AES-256 key must be %d bytes", AES256KeyBytes)
	}
	if len(iv) != AESGCMNonceBytes {
		return nil, fmt.Errorf("AES-GCM nonce must be %d bytes", AESGCMNonceBytes)
	}
	if len(tag) != AESGCMTagBytes {
		return nil, fmt.Errorf("AES-GCM tag must be %d bytes", AESGCMTagBytes)
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	sealed := make([]byte, 0, len(ct)+len(tag))
	sealed = append(sealed, ct...)
	sealed = append(sealed, tag...)
	return gcm.Open(nil, iv, sealed, aad)
}

func hmacSHA256Bytes(key, data []byte) [32]byte {
	mac := hmac.New(sha256.New, key)
	mac.Write(data)
	var out [32]byte
	copy(out[:], mac.Sum(nil))
	return out
}

// DeriveRSASearchSeedHex derives a deterministic HMAC-SHA256 search seed from an RSA private key.
func DeriveRSASearchSeedHex(privRaw string) (string, error) {
	priv, _, err := ParseRSAPrivate(privRaw)
	if err != nil {
		return "", err
	}
	pkcs8DER, err := x509.MarshalPKCS8PrivateKey(priv)
	if err != nil {
		return "", err
	}
	d := hmacSHA256Bytes(pkcs8DER, rsaSearchSeedLabel)
	return hex.EncodeToString(d[:]), nil
}

// BuildRSABlindSearchTokens builds HMAC-SHA256 blind tokens ("bt_<16 hex>") for ciphertext search.
func BuildRSABlindSearchTokens(seedHex, text string, maxTerms int) (string, error) {
	seed, err := DecodeHexClean(seedHex)
	if err != nil {
		return "", err
	}
	terms := ExtractNormalizedSearchTerms(text, maxTerms)
	tokens := make([]string, 0, len(terms))
	for _, term := range terms {
		mac := hmacSHA256Bytes(seed, []byte(term))
		tokens = append(tokens, "bt_"+hex.EncodeToString(mac[:])[:16])
	}
	return strings.Join(tokens, " "), nil
}

type sha256CounterPRNG struct {
	seed    []byte
	counter uint32
	block   [32]byte
	offset  int
}

func newSHA256CounterPRNG(seedHex string, domain []byte) (*sha256CounterPRNG, error) {
	seedBytes, err := DecodeHexClean(seedHex)
	if err != nil {
		return nil, err
	}
	combined := append(append([]byte{}, seedBytes...), domain...)
	return &sha256CounterPRNG{seed: combined, offset: 32}, nil
}

func (p *sha256CounterPRNG) nextUint32() uint32 {
	if p.offset+4 > 32 {
		var c [4]byte
		binary.BigEndian.PutUint32(c[:], p.counter)
		p.counter++
		buf := append(append([]byte{}, p.seed...), c[:]...)
		p.block = sha256.Sum256(buf)
		p.offset = 0
	}
	v := binary.BigEndian.Uint32(p.block[p.offset : p.offset+4])
	p.offset += 4
	return v
}

// TransformRSAOrthogonalVector applies the 2-round keyed orthogonal transform using SHA-256 PRNG,
// preserving inner products and cosine similarity while scrambling coordinates.
func TransformRSAOrthogonalVector(seedHex string, vec []float32) ([]float32, error) {
	d := len(vec)
	if d == 0 {
		return []float32{}, nil
	}
	cur := make([]float32, d)
	copy(cur, vec)
	prng, err := newSHA256CounterPRNG(seedHex, rsaOrthoRoundLabel)
	if err != nil {
		return nil, err
	}
	perm := make([]int, d)
	tmp := make([]float32, d)

	for round := 0; round < 2; round++ {
		for i := 0; i < d; i++ {
			if (prng.nextUint32() & 1) == 1 {
				cur[i] = -cur[i]
			}
		}
		for i := 0; i < d; i++ {
			perm[i] = i
		}
		for i := d - 1; i > 0; i-- {
			j := int(prng.nextUint32() % uint32(i+1))
			perm[i], perm[j] = perm[j], perm[i]
		}
		for i := 0; i < d; i++ {
			tmp[i] = cur[perm[i]]
		}
		for k := 0; k+4 <= d; k += 4 {
			a, b, c, e := tmp[k], tmp[k+1], tmp[k+2], tmp[k+3]
			cur[k] = 0.5 * (a + b + c + e)
			cur[k+1] = 0.5 * (a - b + c - e)
			cur[k+2] = 0.5 * (a + b - c - e)
			cur[k+3] = 0.5 * (a - b - c + e)
		}
		for k := d - (d % 4); k < d; k++ {
			cur[k] = tmp[k]
		}
	}
	return cur, nil
}

// PassphraseBackupEnvelope wraps a private key backup with PBKDF2-HMAC-SHA256 + AES-256-GCM.
type PassphraseBackupEnvelope struct {
	V          int    `json:"v"`
	Type       string `json:"type"`
	KDF        string `json:"kdf"`
	Iterations int    `json:"iterations"`
	Cipher     string `json:"cipher"`
	Salt       string `json:"salt"`
	IV         string `json:"iv"`
	Tag        string `json:"tag"`
	CT         string `json:"ct"`
}

// EncryptKeyBackupAESGCM protects a serialized key with PBKDF2-HMAC-SHA256 and AES-256-GCM.
func EncryptKeyBackupAESGCM(passphrase string, plaintext []byte) (*PassphraseBackupEnvelope, error) {
	if len(passphrase) < 8 {
		return nil, errors.New("passphrase must be at least 8 characters")
	}
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return nil, err
	}
	key, err := pbkdf2.Key(sha256.New, passphrase, salt, PBKDF2Iterations, AES256KeyBytes)
	if err != nil {
		return nil, err
	}
	iv, ct, tag, err := AESGCMEncryptAuth(key, plaintext, []byte("xingyu-keyring-backup/v1"))
	if err != nil {
		return nil, err
	}
	return &PassphraseBackupEnvelope{
		V:          1,
		Type:       "xingyu-keyring-backup",
		KDF:        "PBKDF2-HMAC-SHA256",
		Iterations: PBKDF2Iterations,
		Cipher:     "AES-256-GCM",
		Salt:       hex.EncodeToString(salt),
		IV:         hex.EncodeToString(iv),
		Tag:        hex.EncodeToString(tag),
		CT:         base64.StdEncoding.EncodeToString(ct),
	}, nil
}

// DecryptKeyBackupAESGCM unwraps a PBKDF2-HMAC-SHA256 + AES-256-GCM key backup envelope.
func DecryptKeyBackupAESGCM(passphrase string, env *PassphraseBackupEnvelope) ([]byte, error) {
	if env == nil || env.V != 1 || env.Type != "xingyu-keyring-backup" || env.KDF != "PBKDF2-HMAC-SHA256" || env.Cipher != "AES-256-GCM" {
		return nil, errors.New("invalid AES-GCM keyring backup envelope")
	}
	if env.Iterations < PBKDF2Iterations {
		return nil, fmt.Errorf("PBKDF2 iteration count %d is below minimum %d", env.Iterations, PBKDF2Iterations)
	}
	salt, err := DecodeHexClean(env.Salt)
	if err != nil {
		return nil, err
	}
	iv, err := DecodeHexClean(env.IV)
	if err != nil {
		return nil, err
	}
	tag, err := DecodeHexClean(env.Tag)
	if err != nil {
		return nil, err
	}
	ct, err := base64.StdEncoding.DecodeString(env.CT)
	if err != nil {
		return nil, err
	}
	key, err := pbkdf2.Key(sha256.New, passphrase, salt, env.Iterations, AES256KeyBytes)
	if err != nil {
		return nil, err
	}
	return AESGCMDecryptAuth(key, iv, ct, tag, []byte("xingyu-keyring-backup/v1"))
}
