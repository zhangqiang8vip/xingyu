package guomi

import (
	"crypto/subtle"
	"encoding/binary"
	"encoding/hex"
	"fmt"
	"strings"
)

const sm3BlockSize = 64
const SM3DigestBytes = 32

var sm3IV = [8]uint32{
	0x7380166f, 0x4914b2b9, 0x172442d7, 0xda8a0600,
	0xa96f30bc, 0x163138aa, 0xe38dee4d, 0xb0fb0e4e,
}

func rotl32(x uint32, n uint) uint32 {
	s := n & 31
	if s == 0 {
		return x
	}
	return (x << s) | (x >> (32 - s))
}

func p0(x uint32) uint32 { return x ^ rotl32(x, 9) ^ rotl32(x, 17) }
func p1(x uint32) uint32 { return x ^ rotl32(x, 15) ^ rotl32(x, 23) }

func ff(x, y, z uint32, j int) uint32 {
	if j < 16 {
		return x ^ y ^ z
	}
	return (x & y) | (x & z) | (y & z)
}

func gg(x, y, z uint32, j int) uint32 {
	if j < 16 {
		return x ^ y ^ z
	}
	return (x & y) | ((^x) & z)
}

// SM3 computes the GM/T 0004-2012 32-byte digest.
func SM3(msg []byte) [32]byte {
	msgLen := len(msg)
	rem := (msgLen + 1) % sm3BlockSize
	var zeroPad int
	if rem <= 56 {
		zeroPad = 56 - rem
	} else {
		zeroPad = 120 - rem
	}
	padded := make([]byte, msgLen+1+zeroPad+8)
	copy(padded, msg)
	padded[msgLen] = 0x80
	binary.BigEndian.PutUint64(padded[len(padded)-8:], uint64(msgLen)*8)

	v := sm3IV
	var w [68]uint32
	var wPrime [64]uint32

	for offset := 0; offset < len(padded); offset += sm3BlockSize {
		for j := 0; j < 16; j++ {
			w[j] = binary.BigEndian.Uint32(padded[offset+j*4 : offset+j*4+4])
		}
		for j := 16; j < 68; j++ {
			w[j] = p1(w[j-16]^w[j-9]^rotl32(w[j-3], 15)) ^ rotl32(w[j-13], 7) ^ w[j-6]
		}
		for j := 0; j < 64; j++ {
			wPrime[j] = w[j] ^ w[j+4]
		}
		a, b, c, d, e, f, g, h := v[0], v[1], v[2], v[3], v[4], v[5], v[6], v[7]
		for j := 0; j < 64; j++ {
			tj := uint32(0x7a879d8a)
			if j < 16 {
				tj = 0x79cc4519
			}
			a12 := rotl32(a, 12)
			ss1 := rotl32(a12+e+rotl32(tj, uint(j)), 7)
			ss2 := ss1 ^ a12
			tt1 := ff(a, b, c, j) + d + ss2 + wPrime[j]
			tt2 := gg(e, f, g, j) + h + ss1 + w[j]
			d = c
			c = rotl32(b, 9)
			b = a
			a = tt1
			h = g
			g = rotl32(f, 19)
			f = e
			e = p0(tt2)
		}
		v[0] ^= a
		v[1] ^= b
		v[2] ^= c
		v[3] ^= d
		v[4] ^= e
		v[5] ^= f
		v[6] ^= g
		v[7] ^= h
	}

	var out [32]byte
	for i := 0; i < 8; i++ {
		binary.BigEndian.PutUint32(out[i*4:i*4+4], v[i])
	}
	return out
}

func SM3Hex(msg []byte) string {
	d := SM3(msg)
	return hex.EncodeToString(d[:])
}

func HMACSM3(key, msg []byte) [32]byte {
	km := key
	if len(km) > sm3BlockSize {
		d := SM3(km)
		km = d[:]
	}
	var ipad [sm3BlockSize]byte
	var opad [sm3BlockSize]byte
	for i := 0; i < sm3BlockSize; i++ {
		var kb byte
		if i < len(km) {
			kb = km[i]
		}
		ipad[i] = kb ^ 0x36
		opad[i] = kb ^ 0x5c
	}
	innerBuf := make([]byte, sm3BlockSize+len(msg))
	copy(innerBuf[:sm3BlockSize], ipad[:])
	copy(innerBuf[sm3BlockSize:], msg)
	inner := SM3(innerBuf)

	outerBuf := make([]byte, sm3BlockSize+32)
	copy(outerBuf[:sm3BlockSize], opad[:])
	copy(outerBuf[sm3BlockSize:], inner[:])
	return SM3(outerBuf)
}

func DecodeHexClean(s string) ([]byte, error) {
	clean := strings.TrimPrefix(strings.TrimPrefix(strings.TrimSpace(s), "0x"), "0X")
	if len(clean)%2 != 0 {
		return nil, fmt.Errorf("odd hex length")
	}
	return hex.DecodeString(clean)
}

func ConstantTimeEqual(a, b []byte) bool {
	return subtle.ConstantTimeCompare(a, b) == 1
}
