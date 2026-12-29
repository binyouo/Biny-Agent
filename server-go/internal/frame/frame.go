// Package frame implements the length-prefixed JSON framing used by biny-server.
package frame

import (
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
)

// MaxBytes is the largest frame body allowed by protocol v1 (16 MiB).
const MaxBytes = 16 << 20

var (
	// ErrTooLarge means the frame body or its declared length exceeds MaxBytes.
	ErrTooLarge = errors.New("frame exceeds maximum size")
	// ErrShortWrite means the underlying writer accepted zero bytes.
	ErrShortWrite = errors.New("short write")
)

// Encode serializes message and prepends the 4-byte big-endian body length.
func Encode(message any) ([]byte, error) {
	body, err := json.Marshal(message)
	if err != nil {
		return nil, fmt.Errorf("encode frame: %w", err)
	}
	if len(body) > MaxBytes {
		return nil, fmt.Errorf("%w: %d bytes", ErrTooLarge, len(body))
	}
	frame := make([]byte, 4+len(body))
	binary.BigEndian.PutUint32(frame[:4], uint32(len(body)))
	copy(frame[4:], body)
	return frame, nil
}

// Write encodes message and writes the complete frame to w.
func Write(w io.Writer, message any) error {
	frame, err := Encode(message)
	if err != nil {
		return err
	}
	return WriteEncoded(w, frame)
}

// WriteEncoded writes an already encoded frame completely.
func WriteEncoded(w io.Writer, frame []byte) error {
	for len(frame) > 0 {
		n, err := w.Write(frame)
		if err != nil {
			return err
		}
		if n <= 0 {
			return ErrShortWrite
		}
		frame = frame[n:]
	}
	return nil
}

// Read reads one complete frame body. A zero-length body is returned as an
// empty slice so callers can report invalid_json without losing framing.
func Read(r io.Reader) ([]byte, error) {
	var head [4]byte
	if _, err := io.ReadFull(r, head[:]); err != nil {
		return nil, err
	}
	size := binary.BigEndian.Uint32(head[:])
	if size > MaxBytes {
		return nil, fmt.Errorf("%w: %d bytes", ErrTooLarge, size)
	}
	body := make([]byte, size)
	if _, err := io.ReadFull(r, body); err != nil {
		if errors.Is(err, io.EOF) {
			return nil, io.ErrUnexpectedEOF
		}
		return nil, err
	}
	return body, nil
}
