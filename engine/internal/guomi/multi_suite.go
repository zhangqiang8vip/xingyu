package guomi

import (
	"errors"
	"strings"
)

// KeyInfo captures normalized key metadata across both supported E2EE suites:
//   - SM2-SM4-CTR-SM3 (Guomi)
//   - RSA-OAEP-SHA256-AES-256-GCM (International)
type KeyInfo struct {
	Suite       string
	KIDPrefix   string
	AlgLabel    string
	DictVersion string
	PublicKey   string
	PrivateKey  string
	Fingerprint string
}

// IsSupportedSuite reports whether suite is a supported envelope algorithm suite.
func IsSupportedSuite(suite string) bool {
	return suite == SuiteID || suite == RSASuiteID
}

// NormalizeSuiteName maps short aliases ("sm2", "guomi", "rsa", "international")
// or full suite IDs to canonical suite IDs.
func NormalizeSuiteName(raw string) (string, bool) {
	switch strings.ToUpper(strings.TrimSpace(raw)) {
	case "":
		return "", true
	case "SM2", "GUOMI", SuiteID:
		return SuiteID, true
	case "RSA", "RSA-OAEP", "RSA-OAEP-SHA256", "AES-256-GCM", "INTERNATIONAL", RSASuiteID:
		return RSASuiteID, true
	default:
		return "", false
	}
}

// ExpectedRecipientAlg returns the required recipient key-wrap Alg label for suite.
func ExpectedRecipientAlg(suite string) string {
	if suite == RSASuiteID {
		return RSAAlgLabel
	}
	return "SM2"
}

// DictionaryVersionForSuite returns the blind-index MAC identifier stored with chunks.
func DictionaryVersionForSuite(suite string) string {
	if suite == RSASuiteID {
		return "hmac-sha256"
	}
	return "hmac-sm3"
}

// ResolvePublicKeyInfo detects SM2 hex or RSA PEM public keys and returns canonical metadata.
func ResolvePublicKeyInfo(raw string) (*KeyInfo, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil, errors.New("public key is required")
	}
	normPEM := NormalizePEMInput(trimmed)
	if strings.Contains(normPEM, "BEGIN ") {
		_, canonPEM, err := ParseRSAPublic(normPEM)
		if err != nil {
			return nil, err
		}
		fp, err := RSAFingerprint(canonPEM)
		if err != nil {
			return nil, err
		}
		return &KeyInfo{
			Suite:       RSASuiteID,
			KIDPrefix:   "rsa-",
			AlgLabel:    RSAAlgLabel,
			DictVersion: "hmac-sha256",
			PublicKey:   canonPEM,
			Fingerprint: fp,
		}, nil
	}
	_, normPub, err := ParseSM2Public(trimmed)
	if err != nil {
		return nil, err
	}
	fp, err := SM2Fingerprint(normPub)
	if err != nil {
		return nil, err
	}
	return &KeyInfo{
		Suite:       SuiteID,
		KIDPrefix:   "sm2-",
		AlgLabel:    "SM2",
		DictVersion: "hmac-sm3",
		PublicKey:   normPub,
		Fingerprint: fp,
	}, nil
}

// ResolvePrivateKeyInfo detects SM2 hex or RSA PEM private keys and returns canonical metadata.
func ResolvePrivateKeyInfo(raw string) (*KeyInfo, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil, errors.New("private key is required")
	}
	normPEM := NormalizePEMInput(trimmed)
	if strings.Contains(normPEM, "BEGIN ") {
		_, canonPriv, err := ParseRSAPrivate(normPEM)
		if err != nil {
			return nil, err
		}
		pubPEM, err := RSAPublicFromPrivate(canonPriv)
		if err != nil {
			return nil, err
		}
		fp, err := RSAFingerprint(pubPEM)
		if err != nil {
			return nil, err
		}
		return &KeyInfo{
			Suite:       RSASuiteID,
			KIDPrefix:   "rsa-",
			AlgLabel:    RSAAlgLabel,
			DictVersion: "hmac-sha256",
			PublicKey:   pubPEM,
			PrivateKey:  canonPriv,
			Fingerprint: fp,
		}, nil
	}
	clean := strings.TrimPrefix(strings.ToLower(trimmed), "0x")
	pubHex, err := SM2PublicFromPrivate(clean)
	if err != nil {
		return nil, err
	}
	fp, err := SM2Fingerprint(pubHex)
	if err != nil {
		return nil, err
	}
	return &KeyInfo{
		Suite:       SuiteID,
		KIDPrefix:   "sm2-",
		AlgLabel:    "SM2",
		DictVersion: "hmac-sm3",
		PublicKey:   pubHex,
		PrivateKey:  clean,
		Fingerprint: fp,
	}, nil
}

// DeriveSearchSeedForKey derives the blind-search seed matching the private key's suite.
func DeriveSearchSeedForKey(rawPriv string) (suite, seedHex string, err error) {
	info, err := ResolvePrivateKeyInfo(rawPriv)
	if err != nil {
		return "", "", err
	}
	if info.Suite == RSASuiteID {
		seed, err := DeriveRSASearchSeedHex(info.PrivateKey)
		return info.Suite, seed, err
	}
	seed, err := DeriveSearchSeedHex(info.PrivateKey)
	return info.Suite, seed, err
}

// BuildBlindSearchTokensForSuite builds blind search tokens using HMAC-SM3 (SM2) or HMAC-SHA256 (RSA).
func BuildBlindSearchTokensForSuite(suite, seedHex, text string, maxTerms int) (string, error) {
	if suite == RSASuiteID {
		return BuildRSABlindSearchTokens(seedHex, text, maxTerms)
	}
	return BuildBlindSearchTokens(seedHex, text, maxTerms)
}

// TransformOrthogonalVectorForSuite applies the keyed orthogonal transform matching suite.
func TransformOrthogonalVectorForSuite(suite, seedHex string, vec []float32) ([]float32, error) {
	if suite == RSASuiteID {
		return TransformRSAOrthogonalVector(seedHex, vec)
	}
	return TransformOrthogonalVector(seedHex, vec)
}
