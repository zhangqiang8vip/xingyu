package guomi

import (
	"encoding/binary"
	"encoding/hex"
	"regexp"
	"strings"
)

var (
	searchSeedLabel = []byte("XINGYU-E2EE-SEARCH-SEED-v1")
	orthoRoundLabel = []byte("XINGYU-E2EE-ORTHO-v1")
	reASCIITerm     = regexp.MustCompile(`[a-z0-9_]{2,}`)
	reCJKRun        = regexp.MustCompile(`[\x{4e00}-\x{9fff}]+`)
)

func DeriveSearchSeedHex(privateHex string) (string, error) {
	privBytes, err := DecodeHexClean(privateHex)
	if err != nil || len(privBytes) != 32 {
		return "", err
	}
	d := HMACSM3(privBytes, searchSeedLabel)
	return hex.EncodeToString(d[:]), nil
}

func ExtractNormalizedSearchTerms(text string, maxTerms int) []string {
	if maxTerms <= 0 {
		maxTerms = 256
	}
	seen := make(map[string]struct{}, maxTerms)
	out := make([]string, 0, maxTerms)
	add := func(term string) {
		if len(out) >= maxTerms {
			return
		}
		if _, ok := seen[term]; ok {
			return
		}
		seen[term] = struct{}{}
		out = append(out, term)
	}
	lower := strings.ToLower(text)
	for _, w := range reASCIITerm.FindAllString(lower, -1) {
		if len(out) >= maxTerms {
			break
		}
		add(w)
	}
	for _, run := range reCJKRun.FindAllString(lower, -1) {
		if len(out) >= maxTerms {
			break
		}
		runes := []rune(run)
		for i := 0; i < len(runes) && len(out) < maxTerms; i++ {
			add(string(runes[i]))
			if i+1 < len(runes) && len(out) < maxTerms {
				add(string(runes[i : i+2]))
			}
		}
	}
	return out
}

func BuildBlindSearchTokens(seedHex, text string, maxTerms int) (string, error) {
	seed, err := DecodeHexClean(seedHex)
	if err != nil {
		return "", err
	}
	terms := ExtractNormalizedSearchTerms(text, maxTerms)
	tokens := make([]string, 0, len(terms))
	for _, term := range terms {
		mac := HMACSM3(seed, []byte(term))
		tokens = append(tokens, "bt_"+hex.EncodeToString(mac[:])[:16])
	}
	return strings.Join(tokens, " "), nil
}

type sm3CounterPRNG struct {
	seed    []byte
	counter uint32
	block   [32]byte
	offset  int
}

func newSM3CounterPRNG(seedHex string, domain []byte) (*sm3CounterPRNG, error) {
	seedBytes, err := DecodeHexClean(seedHex)
	if err != nil {
		return nil, err
	}
	combined := append(append([]byte{}, seedBytes...), domain...)
	return &sm3CounterPRNG{seed: combined, offset: 32}, nil
}

func (p *sm3CounterPRNG) nextUint32() uint32 {
	if p.offset+4 > 32 {
		var c [4]byte
		binary.BigEndian.PutUint32(c[:], p.counter)
		p.counter++
		p.block = SM3(append(append([]byte{}, p.seed...), c[:]...))
		p.offset = 0
	}
	v := binary.BigEndian.Uint32(p.block[p.offset : p.offset+4])
	p.offset += 4
	return v
}

// TransformOrthogonalVector applies the exact 2-round keyed orthogonal transform matching TypeScript.
func TransformOrthogonalVector(seedHex string, vec []float32) ([]float32, error) {
	d := len(vec)
	if d == 0 {
		return []float32{}, nil
	}
	cur := make([]float32, d)
	copy(cur, vec)
	prng, err := newSM3CounterPRNG(seedHex, orthoRoundLabel)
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
