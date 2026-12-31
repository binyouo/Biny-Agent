package frame

import (
	"bytes"
	"encoding/binary"
	"errors"
	"io"
	"strings"
	"testing"
	"testing/iotest"
)

func TestFrameRoundTripAcrossSmallReads(t *testing.T) {
	var buffer bytes.Buffer
	long := strings.Repeat("中文🙂 result ", 20_000)
	for _, text := range []string{"你好", long, "末尾"} {
		if err := Write(&buffer, map[string]string{"text": text}); err != nil {
			t.Fatal(err)
		}
	}

	reader := iotest.OneByteReader(&buffer)
	for _, want := range []string{"你好", long, "末尾"} {
		body, err := Read(reader)
		if err != nil {
			t.Fatal(err)
		}
		if !bytes.Contains(body, []byte(want)) {
			t.Fatalf("body does not contain %q", want)
		}
	}
	if _, err := Read(reader); !errors.Is(err, io.EOF) {
		t.Fatalf("after frames: err = %v", err)
	}
}

func TestFrameRejectsOversizedBody(t *testing.T) {
	huge := strings.Repeat("a", MaxBytes)
	if _, err := Encode(map[string]string{"data": huge}); !errors.Is(err, ErrTooLarge) {
		t.Fatalf("Encode oversized: err = %v", err)
	}
	var buffer bytes.Buffer
	if err := Write(&buffer, map[string]string{"data": huge}); !errors.Is(err, ErrTooLarge) {
		t.Fatalf("Write oversized: err = %v", err)
	}
	if buffer.Len() != 0 {
		t.Fatalf("oversized write emitted %d bytes", buffer.Len())
	}
}

func TestFrameReadRejectsOversizedHeader(t *testing.T) {
	head := binary.BigEndian.AppendUint32(nil, MaxBytes+1)
	if _, err := Read(bytes.NewReader(head)); !errors.Is(err, ErrTooLarge) {
		t.Fatalf("err = %v", err)
	}
}

func TestFrameReadTruncatedAndZeroLength(t *testing.T) {
	head := binary.BigEndian.AppendUint32(nil, 10)
	if _, err := Read(bytes.NewReader(append(head, "half"...))); !errors.Is(err, io.ErrUnexpectedEOF) {
		t.Fatalf("truncated: err = %v", err)
	}
	zero := binary.BigEndian.AppendUint32(nil, 0)
	body, err := Read(bytes.NewReader(zero))
	if err != nil || len(body) != 0 {
		t.Fatalf("zero frame: body=%q err=%v", body, err)
	}
}

func TestWriteEncodedHandlesPartialWriter(t *testing.T) {
	frameBytes, err := Encode(map[string]any{"ok": true})
	if err != nil {
		t.Fatal(err)
	}
	writer := &oneByteWriter{}
	if err := WriteEncoded(writer, frameBytes); err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(writer.buf, frameBytes) {
		t.Fatalf("got %d bytes, want %d", len(writer.buf), len(frameBytes))
	}
}

type oneByteWriter struct {
	buf []byte
}

func (w *oneByteWriter) Write(p []byte) (int, error) {
	if len(p) == 0 {
		return 0, nil
	}
	w.buf = append(w.buf, p[0])
	return 1, nil
}
