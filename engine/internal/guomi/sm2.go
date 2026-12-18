package guomi

import (
	"crypto/rand"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"math/big"
	"strings"
)

var (
	sm2P, _  = new(big.Int).SetString("FFFFFFFEFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF00000000FFFFFFFFFFFFFFFF", 16)
	sm2A, _  = new(big.Int).SetString("FFFFFFFEFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF00000000FFFFFFFFFFFFFFFC", 16)
	sm2B, _  = new(big.Int).SetString("28E9FA9E9D9F5E344D5A9E4BCF6509A7F39789F515AB8F92DDBCBD414D940E93", 16)
	sm2N, _  = new(big.Int).SetString("FFFFFFFEFFFFFFFFFFFFFFFFFFFFFFFF7203DF6B21C6052B53BBF40939D54123", 16)
	sm2Gx, _ = new(big.Int).SetString("32C4AE2C1F1981195F9904466A39C9948FE30BBFF2660BE1715A4589334C74C7", 16)
	sm2Gy, _ = new(big.Int).SetString("BC3736A2F4F6779C59BDCEE36B692153D0A9877CC62A474002DF32E52139F0A0", 16)
)

type sm2Point struct{ x, y *big.Int }

func modP(v *big.Int) *big.Int {
	r := new(big.Int).Mod(v, sm2P)
	if r.Sign() < 0 {
		r.Add(r, sm2P)
	}
	return r
}

func invP(a *big.Int) *big.Int {
	return new(big.Int).ModInverse(modP(a), sm2P)
}

func pointAdd(p1, p2 *sm2Point) *sm2Point {
	if p1 == nil {
		return p2
	}
	if p2 == nil {
		return p1
	}
	if p1.x.Cmp(p2.x) == 0 {
		sumY := new(big.Int).Add(p1.y, p2.y)
		if modP(sumY).Sign() == 0 {
			return nil
		}
		threeX2 := new(big.Int).Mul(big.NewInt(3), new(big.Int).Mul(p1.x, p1.x))
		num := threeX2.Add(threeX2, sm2A)
		den := invP(new(big.Int).Mul(big.NewInt(2), p1.y))
		lam := modP(new(big.Int).Mul(num, den))
		x3 := modP(new(big.Int).Sub(new(big.Int).Mul(lam, lam), new(big.Int).Mul(big.NewInt(2), p1.x)))
		y3 := modP(new(big.Int).Sub(new(big.Int).Mul(lam, new(big.Int).Sub(p1.x, x3)), p1.y))
		return &sm2Point{x: x3, y: y3}
	}
	num := new(big.Int).Sub(p2.y, p1.y)
	den := invP(new(big.Int).Sub(p2.x, p1.x))
	lam := modP(new(big.Int).Mul(num, den))
	x3 := modP(new(big.Int).Sub(new(big.Int).Sub(new(big.Int).Mul(lam, lam), p1.x), p2.x))
	y3 := modP(new(big.Int).Sub(new(big.Int).Mul(lam, new(big.Int).Sub(p1.x, x3)), p1.y))
	return &sm2Point{x: x3, y: y3}
}

func pointMul(k *big.Int, pt *sm2Point) *sm2Point {
	var res *sm2Point
	addend := pt
	for i := 0; i < k.BitLen(); i++ {
		if k.Bit(i) == 1 {
			res = pointAdd(res, addend)
		}
		addend = pointAdd(addend, addend)
	}
	return res
}

func bigTo32(v *big.Int) []byte {
	out := make([]byte, 32)
	b := v.Bytes()
	copy(out[32-len(b):], b)
	return out
}

func sm2KDF(x2, y2 []byte, klen int) []byte {
	z := append(append([]byte{}, x2...), y2...)
	out := make([]byte, 0, klen)
	for counter := uint32(1); len(out) < klen; counter++ {
		var c [4]byte
		binary.BigEndian.PutUint32(c[:], counter)
		block := SM3(append(append([]byte{}, z...), c[:]...))
		need := klen - len(out)
		if need > 32 {
			need = 32
		}
		out = append(out, block[:need]...)
	}
	return out
}

func isOnCurve(x, y *big.Int) bool {
	if x.Sign() < 0 || y.Sign() < 0 || x.Cmp(sm2P) >= 0 || y.Cmp(sm2P) >= 0 {
		return false
	}
	lhs := modP(new(big.Int).Mul(y, y))
	x3 := new(big.Int).Mul(x, new(big.Int).Mul(x, x))
	ax := new(big.Int).Mul(sm2A, x)
	rhs := modP(new(big.Int).Add(new(big.Int).Add(x3, ax), sm2B))
	return lhs.Cmp(rhs) == 0
}

func ParseSM2Public(pubHex string) (*sm2Point, string, error) {
	raw := strings.TrimPrefix(strings.ToLower(strings.TrimSpace(pubHex)), "0x")
	if len(raw) != 130 || !strings.HasPrefix(raw, "04") {
		return nil, "", errors.New("sm2_public_key_format")
	}
	b, err := hex.DecodeString(raw)
	if err != nil || len(b) != 65 {
		return nil, "", errors.New("sm2_public_key_format")
	}
	x := new(big.Int).SetBytes(b[1:33])
	y := new(big.Int).SetBytes(b[33:65])
	if !isOnCurve(x, y) {
		return nil, "", errors.New("sm2_public_key_not_on_curve")
	}
	return &sm2Point{x: x, y: y}, raw, nil
}

func SM2Fingerprint(pubHex string) (string, error) {
	_, norm, err := ParseSM2Public(pubHex)
	if err != nil {
		return "", err
	}
	b, _ := hex.DecodeString(norm)
	d := SM3(b)
	return hex.EncodeToString(d[:])[:16], nil
}

func SM2GenerateKeyPair() (privHex, pubHex string, err error) {
	d, err := rand.Int(rand.Reader, new(big.Int).Sub(sm2N, big.NewInt(1)))
	if err != nil {
		return "", "", err
	}
	d.Add(d, big.NewInt(1))
	pub := pointMul(d, &sm2Point{x: sm2Gx, y: sm2Gy})
	if pub == nil {
		return "", "", errors.New("sm2_keygen_failed")
	}
	return fmt.Sprintf("%064x", d), "04" + hex.EncodeToString(bigTo32(pub.x)) + hex.EncodeToString(bigTo32(pub.y)), nil
}

func SM2PublicFromPrivate(privHex string) (string, error) {
	clean := strings.TrimPrefix(strings.ToLower(strings.TrimSpace(privHex)), "0x")
	if len(clean) != 64 {
		return "", errors.New("sm2_invalid_private")
	}
	b, err := hex.DecodeString(clean)
	if err != nil {
		return "", errors.New("sm2_invalid_private")
	}
	d := new(big.Int).SetBytes(b)
	if d.Sign() <= 0 || d.Cmp(sm2N) >= 0 {
		return "", errors.New("sm2_invalid_private")
	}
	pub := pointMul(d, &sm2Point{x: sm2Gx, y: sm2Gy})
	if pub == nil {
		return "", errors.New("sm2_invalid_private")
	}
	return "04" + hex.EncodeToString(bigTo32(pub.x)) + hex.EncodeToString(bigTo32(pub.y)), nil
}

func SM2Encrypt(pubHex string, data []byte) ([]byte, error) {
	pt, _, err := ParseSM2Public(pubHex)
	if err != nil {
		return nil, err
	}
	var c1, shared *sm2Point
	var t []byte
	for i := 0; i < 64; i++ {
		k, err := rand.Int(rand.Reader, new(big.Int).Sub(sm2N, big.NewInt(1)))
		if err != nil {
			return nil, err
		}
		k.Add(k, big.NewInt(1))
		c1 = pointMul(k, &sm2Point{x: sm2Gx, y: sm2Gy})
		shared = pointMul(k, pt)
		if c1 == nil || shared == nil {
			continue
		}
		t = sm2KDF(bigTo32(shared.x), bigTo32(shared.y), len(data))
		nonZero := false
		for _, b := range t {
			if b != 0 {
				nonZero = true
				break
			}
		}
		if nonZero {
			break
		}
	}
	if c1 == nil || shared == nil {
		return nil, errors.New("sm2_encrypt_failed")
	}
	c2 := make([]byte, len(data))
	for i := range data {
		c2[i] = data[i] ^ t[i]
	}
	c3Input := append(bigTo32(shared.x), data...)
	c3Input = append(c3Input, bigTo32(shared.y)...)
	c3 := SM3(c3Input)
	out := make([]byte, 0, 1+32+32+32+len(c2))
	out = append(out, 4)
	out = append(out, bigTo32(c1.x)...)
	out = append(out, bigTo32(c1.y)...)
	out = append(out, c3[:]...)
	out = append(out, c2...)
	return out, nil
}

func SM2Decrypt(privHex string, blob []byte) ([]byte, error) {
	if len(blob) < 97 || blob[0] != 4 {
		return nil, errors.New("sm2_ciphertext_format")
	}
	x1 := new(big.Int).SetBytes(blob[1:33])
	y1 := new(big.Int).SetBytes(blob[33:65])
	if !isOnCurve(x1, y1) {
		return nil, errors.New("sm2_ciphertext_invalid")
	}
	c3 := blob[65:97]
	c2 := blob[97:]
	clean := strings.TrimPrefix(strings.ToLower(strings.TrimSpace(privHex)), "0x")
	if len(clean) != 64 {
		return nil, errors.New("sm2_invalid_private")
	}
	db, err := hex.DecodeString(clean)
	if err != nil {
		return nil, errors.New("sm2_invalid_private")
	}
	d := new(big.Int).SetBytes(db)
	if d.Sign() <= 0 || d.Cmp(sm2N) >= 0 {
		return nil, errors.New("sm2_invalid_private")
	}
	shared := pointMul(d, &sm2Point{x: x1, y: y1})
	if shared == nil {
		return nil, errors.New("sm2_ciphertext_invalid")
	}
	t := sm2KDF(bigTo32(shared.x), bigTo32(shared.y), len(c2))
	msg := make([]byte, len(c2))
	for i := range c2 {
		msg[i] = c2[i] ^ t[i]
	}
	checkInput := append(bigTo32(shared.x), msg...)
	checkInput = append(checkInput, bigTo32(shared.y)...)
	check := SM3(checkInput)
	if !ConstantTimeEqual(check[:], c3) {
		return nil, errors.New("sm2_c3_mismatch")
	}
	return msg, nil
}
