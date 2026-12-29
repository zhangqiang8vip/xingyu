package guomi

import (
	"crypto/rand"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"regexp"
	"strings"
)

const SuiteID = "SM2-SM4-CTR-SM3"

type Recipient struct {
	KID  string `json:"kid"`
	FP   string `json:"fp"`
	Alg  string `json:"alg"`
	Wrap string `json:"wrap"`
}

type DocEnvelope struct {
	V          int         `json:"v"`
	Type       string      `json:"type"`
	Suite      string      `json:"suite"`
	KID        string      `json:"kid"`
	MaskTitle  string      `json:"mask_title,omitempty"`
	IV         string      `json:"iv"`
	Tag        string      `json:"tag"`
	CT         string      `json:"ct"`
	Recipients []Recipient `json:"recipients"`
}

type DocPayload struct {
	Title           string   `json:"title"`
	Summary         string   `json:"summary"`
	Tags            []string `json:"tags"`
	ContentMarkdown string   `json:"content_markdown"`
}

type ChunkEnvelope struct {
	V          int         `json:"v"`
	Type       string      `json:"type"`
	Suite      string      `json:"suite"`
	KID        string      `json:"kid"`
	IV         string      `json:"iv"`
	Tag        string      `json:"tag"`
	CT         string      `json:"ct"`
	Recipients []Recipient `json:"recipients"`
}

type ChunkPayload struct {
	Title   string `json:"title"`
	ASTPath string `json:"ast_path"`
	Snippet string `json:"snippet"`
}

type VaultField struct {
	Label  string `json:"label"`
	Value  string `json:"value"`
	Secret bool   `json:"secret,omitempty"`
}

type VaultPayload struct {
	Title    string       `json:"title"`
	Username string       `json:"username,omitempty"`
	Password string       `json:"password,omitempty"`
	URL      string       `json:"url,omitempty"`
	Notes    string       `json:"notes,omitempty"`
	Fields   []VaultField `json:"fields,omitempty"`
}

type VaultEnvelope struct {
	V           int         `json:"v"`
	Type        string      `json:"type"`
	Suite       string      `json:"suite"`
	Mode        string      `json:"mode,omitempty"`
	RequiresPin bool        `json:"requiresPin,omitempty"`
	Title       string      `json:"title"`
	Hint        string      `json:"hint,omitempty"`
	KID         string      `json:"kid"`
	IV          string      `json:"iv"`
	Tag         string      `json:"tag"`
	CT          string      `json:"ct"`
	Recipients  []Recipient `json:"recipients"`
}

func sealEnvelopeBytes(aadKind, kid, pubRaw string, plain []byte) (suite, ivHex, tagHex, ctB64 string, rec Recipient, normKID string, fp string, err error) {
	info, err := ResolvePublicKeyInfo(pubRaw)
	if err != nil {
		return "", "", "", "", Recipient{}, "", "", err
	}
	suite = info.Suite
	fp = info.Fingerprint
	normKID = strings.TrimSpace(kid)
	if normKID == "" {
		normKID = info.KIDPrefix + fp[:8]
	}
	aad := envelopeAAD(aadKind, normKID)
	if suite == RSASuiteID {
		dek := make([]byte, AES256KeyBytes)
		if _, err := rand.Read(dek); err != nil {
			return "", "", "", "", Recipient{}, "", "", err
		}
		iv, ct, tag, err := AESGCMEncryptAuth(dek, plain, aad)
		if err != nil {
			return "", "", "", "", Recipient{}, "", "", err
		}
		wrap, err := RSAEncrypt(info.PublicKey, dek)
		if err != nil {
			return "", "", "", "", Recipient{}, "", "", err
		}
		rec = Recipient{
			KID:  normKID,
			FP:   fp,
			Alg:  RSAAlgLabel,
			Wrap: base64.StdEncoding.EncodeToString(wrap),
		}
		return suite, hex.EncodeToString(iv), hex.EncodeToString(tag), base64.StdEncoding.EncodeToString(ct), rec, normKID, fp, nil
	}
	dek := make([]byte, SM4KeyBytes)
	if _, err := rand.Read(dek); err != nil {
		return "", "", "", "", Recipient{}, "", "", err
	}
	iv, ct, tag, err := SM4EncryptAuth(dek, plain, aad)
	if err != nil {
		return "", "", "", "", Recipient{}, "", "", err
	}
	wrap, err := SM2Encrypt(info.PublicKey, dek)
	if err != nil {
		return "", "", "", "", Recipient{}, "", "", err
	}
	rec = Recipient{
		KID:  normKID,
		FP:   fp,
		Alg:  "SM2",
		Wrap: base64.StdEncoding.EncodeToString(wrap),
	}
	return suite, hex.EncodeToString(iv), hex.EncodeToString(tag), base64.StdEncoding.EncodeToString(ct), rec, normKID, fp, nil
}

func SealDocEnvelope(payload DocPayload, kid, pubRaw, maskTitle string) (*DocEnvelope, string, error) {
	if payload.Tags == nil {
		payload.Tags = []string{}
	}
	plain, err := json.Marshal(payload)
	if err != nil {
		return nil, "", err
	}
	suite, ivHex, tagHex, ctB64, rec, normKID, fp, err := sealEnvelopeBytes("xingyu-doc-e2ee/v1", kid, pubRaw, plain)
	if err != nil {
		return nil, "", err
	}
	mt := strings.TrimSpace(maskTitle)
	if mt == "" {
		mt = "Private document · " + fp[:8]
	}
	env := &DocEnvelope{
		V:          1,
		Type:       "xingyu-doc-e2ee",
		Suite:      suite,
		KID:        normKID,
		MaskTitle:  mt,
		IV:         ivHex,
		Tag:        tagHex,
		CT:         ctB64,
		Recipients: []Recipient{rec},
	}
	b, err := json.Marshal(env)
	if err != nil {
		return nil, "", err
	}
	return env, string(b), nil
}

func SealChunkEnvelope(payload ChunkPayload, kid, pubRaw string) (string, error) {
	plain, err := json.Marshal(payload)
	if err != nil {
		return "", err
	}
	suite, ivHex, tagHex, ctB64, rec, normKID, _, err := sealEnvelopeBytes("xingyu-chunk-e2ee/v1", kid, pubRaw, plain)
	if err != nil {
		return "", err
	}
	env := ChunkEnvelope{
		V:          1,
		Type:       "xingyu-chunk-e2ee",
		Suite:      suite,
		KID:        normKID,
		IV:         ivHex,
		Tag:        tagHex,
		CT:         ctB64,
		Recipients: []Recipient{rec},
	}
	b, err := json.Marshal(env)
	if err != nil {
		return "", err
	}
	return string(b), nil
}

func SealVaultEnvelope(payload VaultPayload, kid, pubRaw, hint, mode string) (*VaultEnvelope, string, error) {
	if strings.TrimSpace(payload.Title) == "" {
		payload.Title = "Encrypted credential"
	}
	plain, err := json.Marshal(payload)
	if err != nil {
		return nil, "", err
	}
	suite, ivHex, tagHex, ctB64, rec, normKID, _, err := sealEnvelopeBytes("xingyu-vault/v1", kid, pubRaw, plain)
	if err != nil {
		return nil, "", err
	}
	env := &VaultEnvelope{
		V:          1,
		Type:       "xingyu-vault",
		Suite:      suite,
		Mode:       strings.TrimSpace(mode),
		Title:      payload.Title,
		Hint:       strings.TrimSpace(hint),
		KID:        normKID,
		IV:         ivHex,
		Tag:        tagHex,
		CT:         ctB64,
		Recipients: []Recipient{rec},
	}
	b, err := json.MarshalIndent(env, "", "  ")
	if err != nil {
		return nil, "", err
	}
	return env, string(b), nil
}

func OpenVaultEnvelope(raw, privRaw string) (*VaultPayload, error) {
	var env VaultEnvelope
	if err := json.Unmarshal([]byte(strings.TrimSpace(raw)), &env); err != nil {
		return nil, errors.New("invalid vault JSON")
	}
	if env.V != 1 || env.Type != "xingyu-vault" || !IsSupportedSuite(env.Suite) || len(env.Recipients) == 0 {
		return nil, errors.New("invalid xingyu-vault fields")
	}
	plain, err := openEnvelopeBytes("xingyu-vault/v1", env.Suite, env.KID, env.IV, env.Tag, env.CT, env.Recipients, privRaw)
	if err != nil {
		return nil, err
	}
	var out VaultPayload
	if err := json.Unmarshal(plain, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

var vaultFencePattern = regexp.MustCompile("(?s)```xingyu-vault\\s*\\n(.*?)```")
var vaultInlinePattern = regexp.MustCompile("`xyv1:([A-Za-z0-9_-]+)`")

// ParseInlineVaultToken decodes a base64url inline `xyv1:` token JSON body.
func ParseInlineVaultToken(raw string) (string, bool) {
	trimmed := strings.Trim(strings.TrimSpace(raw), "`")
	if !strings.HasPrefix(trimmed, "xyv1:") {
		return "", false
	}
	b, err := base64.RawURLEncoding.DecodeString(strings.TrimPrefix(trimmed, "xyv1:"))
	if err != nil {
		return "", false
	}
	return string(b), true
}

// DecryptMarkdownVaults unwraps inline xingyu-vault fenced blocks and xyv1 inline chips inside markdown when authorized.
func DecryptMarkdownVaults(markdown, privHex string) (string, int) {
	if strings.TrimSpace(privHex) == "" || (!strings.Contains(markdown, "xingyu-vault") && !strings.Contains(markdown, "`xyv1:")) {
		return markdown, 0
	}
	count := 0
	out := vaultFencePattern.ReplaceAllStringFunc(markdown, func(full string) string {
		m := vaultFencePattern.FindStringSubmatch(full)
		if len(m) < 2 {
			return full
		}
		opened, err := OpenVaultEnvelope(m[1], privHex)
		if err != nil {
			return full
		}
		count++
		b, _ := json.MarshalIndent(opened, "", "  ")
		return "\n[DECRYPTED_VAULT: " + opened.Title + "]\n```json\n" + string(b) + "\n```\n"
	})
	out = vaultInlinePattern.ReplaceAllStringFunc(out, func(full string) string {
		rawJSON, ok := ParseInlineVaultToken(full)
		if !ok {
			return full
		}
		opened, err := OpenVaultEnvelope(rawJSON, privHex)
		if err != nil {
			return full
		}
		count++
		if opened.Notes != "" {
			return opened.Notes
		}
		if opened.Password != "" {
			return opened.Password
		}
		return opened.Title
	})
	return out, count
}

func envelopeAAD(kind, kid string) []byte {
	var l4 [4]byte
	binary.BigEndian.PutUint32(l4[:], uint32(len(kid)))
	out := make([]byte, 0, len(kind)+4+len(kid))
	out = append(out, kind...)
	out = append(out, l4[:]...)
	out = append(out, kid...)
	return out
}

func ParseDocEnvelope(raw string) (*DocEnvelope, error) {
	var env DocEnvelope
	if err := json.Unmarshal([]byte(strings.TrimSpace(raw)), &env); err != nil {
		return nil, errors.New("invalid E2EE envelope JSON")
	}
	if env.V != 1 || env.Type != "xingyu-doc-e2ee" || !IsSupportedSuite(env.Suite) ||
		env.KID == "" || env.IV == "" || env.Tag == "" || env.CT == "" || len(env.Recipients) == 0 {
		return nil, errors.New("invalid xingyu-doc-e2ee envelope fields")
	}
	if _, err := DecodeHexClean(env.IV); err != nil {
		return nil, errors.New("invalid envelope iv hex")
	}
	if _, err := DecodeHexClean(env.Tag); err != nil {
		return nil, errors.New("invalid envelope tag hex")
	}
	if _, err := base64.StdEncoding.DecodeString(env.CT); err != nil {
		return nil, errors.New("invalid envelope ct base64")
	}
	wantAlg := ExpectedRecipientAlg(env.Suite)
	for _, r := range env.Recipients {
		if r.Alg != wantAlg || r.Wrap == "" {
			return nil, errors.New("invalid recipient key wrap")
		}
		if _, err := base64.StdEncoding.DecodeString(r.Wrap); err != nil {
			return nil, errors.New("invalid recipient wrap base64")
		}
	}
	return &env, nil
}

func ParseChunkEnvelope(raw string) (*ChunkEnvelope, error) {
	var env ChunkEnvelope
	if err := json.Unmarshal([]byte(strings.TrimSpace(raw)), &env); err != nil {
		return nil, errors.New("invalid E2EE chunk JSON")
	}
	if env.V != 1 || env.Type != "xingyu-chunk-e2ee" || !IsSupportedSuite(env.Suite) ||
		env.KID == "" || env.IV == "" || env.Tag == "" || env.CT == "" || len(env.Recipients) == 0 {
		return nil, errors.New("invalid xingyu-chunk-e2ee fields")
	}
	wantAlg := ExpectedRecipientAlg(env.Suite)
	for _, r := range env.Recipients {
		if r.Alg != wantAlg || r.Wrap == "" {
			return nil, errors.New("invalid recipient key wrap")
		}
	}
	return &env, nil
}

func openEnvelopeBytes(aadKind, suite, kid, ivHex, tagHex, ctB64 string, recipients []Recipient, privRaw string) ([]byte, error) {
	info, err := ResolvePrivateKeyInfo(privRaw)
	if err != nil {
		return nil, err
	}
	if info.Suite != suite {
		return nil, errors.New("private key suite does not match envelope suite")
	}
	myFP := info.Fingerprint
	iv, err := DecodeHexClean(ivHex)
	if err != nil {
		return nil, err
	}
	tag, err := DecodeHexClean(tagHex)
	if err != nil {
		return nil, err
	}
	ct, err := base64.StdEncoding.DecodeString(ctB64)
	if err != nil {
		return nil, err
	}

	var ordered []Recipient
	for _, r := range recipients {
		if r.FP == myFP || r.KID == kid {
			ordered = append(ordered, r)
		}
	}
	if len(ordered) == 0 {
		ordered = recipients
	}

	if suite == RSASuiteID {
		var dek []byte
		for _, r := range ordered {
			if r.Alg != RSAAlgLabel {
				continue
			}
			wrapBytes, err := base64.StdEncoding.DecodeString(r.Wrap)
			if err != nil {
				continue
			}
			if d, err := RSADecrypt(info.PrivateKey, wrapBytes); err == nil && len(d) == AES256KeyBytes {
				dek = d
				break
			}
		}
		if len(dek) != AES256KeyBytes {
			return nil, errors.New("private key cannot unwrap envelope DEK")
		}
		return AESGCMDecryptAuth(dek, iv, ct, tag, envelopeAAD(aadKind, kid))
	}

	var dek []byte
	for _, r := range ordered {
		if r.Alg != "SM2" {
			continue
		}
		wrapBytes, err := base64.StdEncoding.DecodeString(r.Wrap)
		if err != nil {
			continue
		}
		if d, err := SM2Decrypt(info.PrivateKey, wrapBytes); err == nil && len(d) == SM4KeyBytes {
			dek = d
			break
		}
	}
	if len(dek) != SM4KeyBytes {
		return nil, errors.New("private key cannot unwrap envelope DEK")
	}
	return SM4DecryptAuth(dek, iv, ct, tag, envelopeAAD(aadKind, kid))
}

func OpenDocEnvelope(raw, privRaw string) (*DocPayload, error) {
	env, err := ParseDocEnvelope(raw)
	if err != nil {
		return nil, err
	}
	plain, err := openEnvelopeBytes("xingyu-doc-e2ee/v1", env.Suite, env.KID, env.IV, env.Tag, env.CT, env.Recipients, privRaw)
	if err != nil {
		return nil, err
	}
	var out DocPayload
	if err := json.Unmarshal(plain, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func OpenChunkEnvelope(raw, privRaw string) (*ChunkPayload, error) {
	env, err := ParseChunkEnvelope(raw)
	if err != nil {
		return nil, err
	}
	plain, err := openEnvelopeBytes("xingyu-chunk-e2ee/v1", env.Suite, env.KID, env.IV, env.Tag, env.CT, env.Recipients, privRaw)
	if err != nil {
		return nil, err
	}
	var out ChunkPayload
	if err := json.Unmarshal(plain, &out); err != nil {
		return nil, err
	}
	return &out, nil
}
