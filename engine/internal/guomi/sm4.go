package guomi

import (
	"crypto/rand"
	"encoding/binary"
	"errors"
	"fmt"
)

const (
	SM4BlockBytes = 16
	SM4KeyBytes   = 16
	SM4IVBytes    = 16
	SM4TagBytes   = 32
	sm4Rounds     = 32
)

var sm4Sbox = [256]byte{
	0xd6, 0x90, 0xe9, 0xfe, 0xcc, 0xe1, 0x3d, 0xb7, 0x16, 0xb6, 0x14, 0xc2, 0x28, 0xfb, 0x2c, 0x05,
	0x2b, 0x67, 0x9a, 0x76, 0x2a, 0xbe, 0x04, 0xc3, 0xaa, 0x44, 0x13, 0x26, 0x49, 0x86, 0x06, 0x99,
	0x9c, 0x42, 0x50, 0xf4, 0x91, 0xef, 0x98, 0x7a, 0x33, 0x54, 0x0b, 0x43, 0xed, 0xcf, 0xac, 0x62,
	0xe4, 0xb3, 0x1c, 0xa9, 0xc9, 0x08, 0xe8, 0x95, 0x80, 0xdf, 0x94, 0xfa, 0x75, 0x8f, 0x3f, 0xa6,
	0x47, 0x07, 0xa7, 0xfc, 0xf3, 0x73, 0x17, 0xba, 0x83, 0x59, 0x3c, 0x19, 0xe6, 0x85, 0x4f, 0xa8,
	0x68, 0x6b, 0x81, 0xb2, 0x71, 0x64, 0xda, 0x8b, 0xf8, 0xeb, 0x0f, 0x4b, 0x70, 0x56, 0x9d, 0x35,
	0x1e, 0x24, 0x0e, 0x5e, 0x63, 0x58, 0xd1, 0xa2, 0x25, 0x22, 0x7c, 0x3b, 0x01, 0x21, 0x78, 0x87,
	0xd4, 0x00, 0x46, 0x57, 0x9f, 0xd3, 0x27, 0x52, 0x4c, 0x36, 0x02, 0xe7, 0xa0, 0xc4, 0xc8, 0x9e,
	0xea, 0xbf, 0x8a, 0xd2, 0x40, 0xc7, 0x38, 0xb5, 0xa3, 0xf7, 0xf2, 0xce, 0xf9, 0x61, 0x15, 0xa1,
	0xe0, 0xae, 0x5d, 0xa4, 0x9b, 0x34, 0x1a, 0x55, 0xad, 0x93, 0x32, 0x30, 0xf5, 0x8c, 0xb1, 0xe3,
	0x1d, 0xf6, 0xe2, 0x2e, 0x82, 0x66, 0xca, 0x60, 0xc0, 0x29, 0x23, 0xab, 0x0d, 0x53, 0x4e, 0x6f,
	0xd5, 0xdb, 0x37, 0x45, 0xde, 0xfd, 0x8e, 0x2f, 0x03, 0xff, 0x6a, 0x72, 0x6d, 0x6c, 0x5b, 0x51,
	0x8d, 0x1b, 0xaf, 0x92, 0xbb, 0xdd, 0xbc, 0x7f, 0x11, 0xd9, 0x5c, 0x41, 0x1f, 0x10, 0x5a, 0xd8,
	0x0a, 0xc1, 0x31, 0x88, 0xa5, 0xcd, 0x7b, 0xbd, 0x2d, 0x74, 0xd0, 0x12, 0xb8, 0xe5, 0xb4, 0xb0,
	0x89, 0x69, 0x97, 0x4a, 0x0c, 0x96, 0x77, 0x7e, 0x65, 0xb9, 0xf1, 0x09, 0xc5, 0x6e, 0xc6, 0x84,
	0x18, 0xf0, 0x7d, 0xec, 0x3a, 0xdc, 0x4d, 0x20, 0x79, 0xee, 0x5f, 0x3e, 0xd7, 0xcb, 0x39, 0x48,
}

var sm4FK = [4]uint32{0xa3b1bac6, 0x56aa3350, 0x677d9197, 0xb27022dc}
var sm4CK = func() [sm4Rounds]uint32 {
	var t [sm4Rounds]uint32
	for i := 0; i < sm4Rounds; i++ {
		b0 := uint32(((4*i + 0) * 7) & 0xff)
		b1 := uint32(((4*i + 1) * 7) & 0xff)
		b2 := uint32(((4*i + 2) * 7) & 0xff)
		b3 := uint32(((4*i + 3) * 7) & 0xff)
		t[i] = (b0 << 24) | (b1 << 16) | (b2 << 8) | b3
	}
	return t
}()

var (
	encSubkeyLabel = []byte("XINGYU-SM4-CTR-ENC-v1")
	macSubkeyLabel = []byte("XINGYU-SM4-CTR-MAC-v1")
	etmDomainLabel = []byte("XINGYU-ETM-SM4-SM3-v1")
)

func sm4Tau(a uint32) uint32 {
	return (uint32(sm4Sbox[(a>>24)&0xff]) << 24) |
		(uint32(sm4Sbox[(a>>16)&0xff]) << 16) |
		(uint32(sm4Sbox[(a>>8)&0xff]) << 8) |
		uint32(sm4Sbox[a&0xff])
}

func sm4RoundT(x uint32) uint32 {
	b := sm4Tau(x)
	return b ^ rotl32(b, 2) ^ rotl32(b, 10) ^ rotl32(b, 18) ^ rotl32(b, 24)
}

func sm4KeyT(x uint32) uint32 {
	b := sm4Tau(x)
	return b ^ rotl32(b, 13) ^ rotl32(b, 23)
}

func sm4ExpandKey(key []byte) ([sm4Rounds]uint32, error) {
	var rk [sm4Rounds]uint32
	if len(key) != SM4KeyBytes {
		return rk, fmt.Errorf("sm4 key must be 16 bytes")
	}
	k0 := binary.BigEndian.Uint32(key[0:4]) ^ sm4FK[0]
	k1 := binary.BigEndian.Uint32(key[4:8]) ^ sm4FK[1]
	k2 := binary.BigEndian.Uint32(key[8:12]) ^ sm4FK[2]
	k3 := binary.BigEndian.Uint32(key[12:16]) ^ sm4FK[3]
	for i := 0; i < sm4Rounds; i++ {
		next := k0 ^ sm4KeyT(k1^k2^k3^sm4CK[i])
		rk[i] = next
		k0, k1, k2, k3 = k1, k2, k3, next
	}
	return rk, nil
}

func sm4CryptBlock(rk *[sm4Rounds]uint32, block []byte, decrypt bool) [16]byte {
	x0 := binary.BigEndian.Uint32(block[0:4])
	x1 := binary.BigEndian.Uint32(block[4:8])
	x2 := binary.BigEndian.Uint32(block[8:12])
	x3 := binary.BigEndian.Uint32(block[12:16])
	for i := 0; i < sm4Rounds; i++ {
		rkey := rk[i]
		if decrypt {
			rkey = rk[sm4Rounds-1-i]
		}
		next := x0 ^ sm4RoundT(x1^x2^x3^rkey)
		x0, x1, x2, x3 = x1, x2, x3, next
	}
	var out [16]byte
	binary.BigEndian.PutUint32(out[0:4], x3)
	binary.BigEndian.PutUint32(out[4:8], x2)
	binary.BigEndian.PutUint32(out[8:12], x1)
	binary.BigEndian.PutUint32(out[12:16], x0)
	return out
}

func SM4CTR(key, iv, data []byte) ([]byte, error) {
	if len(key) != SM4KeyBytes || len(iv) != SM4IVBytes {
		return nil, errors.New("invalid sm4 key or iv length")
	}
	rk, _ := sm4ExpandKey(key)
	var counter [16]byte
	copy(counter[:], iv)
	out := make([]byte, len(data))
	for off := 0; off < len(data); off += SM4BlockBytes {
		ks := sm4CryptBlock(&rk, counter[:], false)
		rem := len(data) - off
		if rem > SM4BlockBytes {
			rem = SM4BlockBytes
		}
		for i := 0; i < rem; i++ {
			out[off+i] = data[off+i] ^ ks[i]
		}
		for i := SM4BlockBytes - 1; i >= 0; i-- {
			counter[i]++
			if counter[i] != 0 {
				break
			}
		}
	}
	return out, nil
}

func deriveEtMSubkeys(masterKey []byte) ([]byte, []byte, error) {
	if len(masterKey) < SM4KeyBytes {
		return nil, nil, errors.New("master key must be at least 16 bytes")
	}
	enc := HMACSM3(masterKey, encSubkeyLabel)
	mac := HMACSM3(masterKey, macSubkeyLabel)
	return enc[:SM4KeyBytes], mac[:], nil
}

func computeEtMTag(macKey, aad, iv, ct []byte) [32]byte {
	buf := make([]byte, 0, len(etmDomainLabel)+12+len(aad)+len(iv)+len(ct))
	var len4 [4]byte
	buf = append(buf, etmDomainLabel...)
	binary.BigEndian.PutUint32(len4[:], uint32(len(aad)))
	buf = append(buf, len4[:]...)
	buf = append(buf, aad...)
	binary.BigEndian.PutUint32(len4[:], uint32(len(iv)))
	buf = append(buf, len4[:]...)
	buf = append(buf, iv...)
	binary.BigEndian.PutUint32(len4[:], uint32(len(ct)))
	buf = append(buf, len4[:]...)
	buf = append(buf, ct...)
	return HMACSM3(macKey, buf)
}

func SM4EncryptAuth(key, plaintext, aad []byte) (iv, ct, tag []byte, err error) {
	iv = make([]byte, SM4IVBytes)
	if _, err = rand.Read(iv); err != nil {
		return nil, nil, nil, err
	}
	encKey, macKey, err := deriveEtMSubkeys(key)
	if err != nil {
		return nil, nil, nil, err
	}
	ct, err = SM4CTR(encKey, iv, plaintext)
	if err != nil {
		return nil, nil, nil, err
	}
	t := computeEtMTag(macKey, aad, iv, ct)
	return iv, ct, t[:], nil
}

func SM4DecryptAuth(key, iv, ct, tag, aad []byte) ([]byte, error) {
	if len(iv) != SM4IVBytes || len(tag) != SM4TagBytes {
		return nil, errors.New("invalid sm4 iv or tag length")
	}
	encKey, macKey, err := deriveEtMSubkeys(key)
	if err != nil {
		return nil, err
	}
	expected := computeEtMTag(macKey, aad, iv, ct)
	if !ConstantTimeEqual(expected[:], tag) {
		return nil, errors.New("sm4-etm authentication failed")
	}
	return SM4CTR(encKey, iv, ct)
}
