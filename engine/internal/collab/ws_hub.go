package collab

import (
	"bufio"
	"crypto/sha1"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"io"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
)

const wsGUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

// WSHub manages live RFC 6455 WebSocket connections grouped by realtime_session_id
// for low-latency Yjs/CRDT binary state sync and awareness broadcast.
type WSHub struct {
	mu    sync.RWMutex
	rooms map[uuid.UUID]map[*wsClient]struct{}
}

type wsClient struct {
	sessionID   uuid.UUID
	principalID uuid.UUID
	conn        net.Conn
	brw         *bufio.ReadWriter
	writeMu     sync.Mutex
}

func NewWSHub() *WSHub {
	return &WSHub{rooms: make(map[uuid.UUID]map[*wsClient]struct{})}
}

func (h *WSHub) ActiveConnections() int {
	h.mu.RLock()
	defer h.mu.RUnlock()
	total := 0
	for _, r := range h.rooms {
		total += len(r)
	}
	return total
}

func (h *WSHub) register(c *wsClient) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.rooms[c.sessionID] == nil {
		h.rooms[c.sessionID] = make(map[*wsClient]struct{})
	}
	h.rooms[c.sessionID][c] = struct{}{}
}

func (h *WSHub) unregister(c *wsClient) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if room, ok := h.rooms[c.sessionID]; ok {
		delete(room, c)
		if len(room) == 0 {
			delete(h.rooms, c.sessionID)
		}
	}
}

// Broadcast sends a text (opcode 1) or binary (opcode 2) Yjs update frame to all peers in the session except sender.
func (h *WSHub) Broadcast(sessionID uuid.UUID, sender *wsClient, opcode byte, payload []byte) {
	h.mu.RLock()
	room := h.rooms[sessionID]
	targets := make([]*wsClient, 0, len(room))
	for c := range room {
		if c != sender {
			targets = append(targets, c)
		}
	}
	h.mu.RUnlock()

	for _, peer := range targets {
		_ = peer.writeFrame(opcode, payload)
	}
}

// ServeWS upgrades an authenticated HTTP request to RFC 6455 WebSocket and relays CRDT frames until close.
func (h *WSHub) ServeWS(w http.ResponseWriter, r *http.Request, sessionID, principalID uuid.UUID, onConnect, onDisconnect func()) error {
	if !strings.EqualFold(r.Header.Get("Upgrade"), "websocket") {
		http.Error(w, "Upgrade: websocket required", http.StatusUpgradeRequired)
		return errors.New("not a websocket upgrade request")
	}
	key := strings.TrimSpace(r.Header.Get("Sec-WebSocket-Key"))
	if key == "" {
		http.Error(w, "missing Sec-WebSocket-Key", http.StatusBadRequest)
		return errors.New("missing Sec-WebSocket-Key")
	}
	hj, ok := w.(http.Hijacker)
	if !ok {
		http.Error(w, "websocket hijack unsupported", http.StatusInternalServerError)
		return errors.New("hijacker unsupported")
	}

	sum := sha1.Sum([]byte(key + wsGUID))
	accept := base64.StdEncoding.EncodeToString(sum[:])

	conn, brw, err := hj.Hijack()
	if err != nil {
		return err
	}
	defer conn.Close()

	resp := "HTTP/1.1 101 Switching Protocols\r\n" +
		"Upgrade: websocket\r\n" +
		"Connection: Upgrade\r\n" +
		"Sec-WebSocket-Accept: " + accept + "\r\n\r\n"
	if _, err := brw.WriteString(resp); err != nil {
		return err
	}
	if err := brw.Flush(); err != nil {
		return err
	}

	client := &wsClient{
		sessionID:   sessionID,
		principalID: principalID,
		conn:        conn,
		brw:         brw,
	}
	h.register(client)
	if onConnect != nil {
		onConnect()
	}
	defer func() {
		h.unregister(client)
		if onDisconnect != nil {
			onDisconnect()
		}
	}()

	for {
		_ = conn.SetReadDeadline(time.Now().Add(5 * time.Minute))
		opcode, payload, err := readWSFrame(brw.Reader)
		if err != nil {
			return nil
		}
		switch opcode {
		case 0x1, 0x2: // text or binary (Yjs update / awareness frame)
			h.Broadcast(sessionID, client, opcode, payload)
		case 0x8: // close
			_ = client.writeFrame(0x8, nil)
			return nil
		case 0x9: // ping -> pong
			_ = client.writeFrame(0xA, payload)
		}
	}
}

func (c *wsClient) writeFrame(opcode byte, payload []byte) error {
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	_ = c.conn.SetWriteDeadline(time.Now().Add(10 * time.Second))

	header := make([]byte, 0, 10)
	header = append(header, 0x80|(opcode&0x0F)) // FIN=1
	n := len(payload)
	switch {
	case n < 126:
		header = append(header, byte(n))
	case n <= 65535:
		header = append(header, 126, byte(n>>8), byte(n))
	default:
		header = append(header, 127)
		var b [8]byte
		binary.BigEndian.PutUint64(b[:], uint64(n))
		header = append(header, b[:]...)
	}
	if _, err := c.brw.Write(header); err != nil {
		return err
	}
	if n > 0 {
		if _, err := c.brw.Write(payload); err != nil {
			return err
		}
	}
	return c.brw.Flush()
}

func readWSFrame(r io.Reader) (byte, []byte, error) {
	var hdr [2]byte
	if _, err := io.ReadFull(r, hdr[:]); err != nil {
		return 0, nil, err
	}
	opcode := hdr[0] & 0x0F
	masked := (hdr[1] & 0x80) != 0
	length := uint64(hdr[1] & 0x7F)
	switch length {
	case 126:
		var ext [2]byte
		if _, err := io.ReadFull(r, ext[:]); err != nil {
			return 0, nil, err
		}
		length = uint64(binary.BigEndian.Uint16(ext[:]))
	case 127:
		var ext [8]byte
		if _, err := io.ReadFull(r, ext[:]); err != nil {
			return 0, nil, err
		}
		length = binary.BigEndian.Uint64(ext[:])
	}
	if length > 4*1024*1024 { // 4MB frame guard
		return 0, nil, errors.New("websocket frame too large")
	}
	var maskKey [4]byte
	if masked {
		if _, err := io.ReadFull(r, maskKey[:]); err != nil {
			return 0, nil, err
		}
	}
	payload := make([]byte, length)
	if length > 0 {
		if _, err := io.ReadFull(r, payload); err != nil {
			return 0, nil, err
		}
		if masked {
			for i := range payload {
				payload[i] ^= maskKey[i%4]
			}
		}
	}
	return opcode, payload, nil
}
