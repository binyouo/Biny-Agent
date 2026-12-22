// Package bridge 通过私有标准输入输出与 Biny 适配器通信：长度前缀加 JSON，不开端口。
package bridge

import (
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
)

// MaxFrameBytes 与适配器的上限一致。Host 单条消息最大 8 MiB，这里留出包装余量。
const MaxFrameBytes = 16 << 20

// ErrFrameSize 表示长度前缀无效。边界已经错位，连接不能继续使用。
var ErrFrameSize = errors.New("适配器发来的数据帧长度无效")

// WriteFrame 写出一帧。
func WriteFrame(w io.Writer, message any) error {
	frame, err := encodeFrame(message)
	if err != nil {
		return err
	}
	_, err = w.Write(frame)
	return err
}

func encodeFrame(message any) ([]byte, error) {
	body, err := json.Marshal(message)
	if err != nil {
		return nil, err
	}
	if len(body) > MaxFrameBytes {
		return nil, fmt.Errorf("请求过大：%d 字节", len(body))
	}
	frame := make([]byte, 4+len(body))
	binary.BigEndian.PutUint32(frame, uint32(len(body)))
	copy(frame[4:], body)
	return frame, nil
}

// ReadFrame 读取完整一帧，按长度读取，不受按行读取的缓冲上限影响。
func ReadFrame(r io.Reader) ([]byte, error) {
	var head [4]byte
	if _, err := io.ReadFull(r, head[:]); err != nil {
		return nil, err
	}
	size := binary.BigEndian.Uint32(head[:])
	if size == 0 || size > MaxFrameBytes {
		return nil, fmt.Errorf("%w (head=%q, size=%d)", ErrFrameSize, head[:], size)
	}
	body := make([]byte, size)
	if _, err := io.ReadFull(r, body); err != nil {
		if errors.Is(err, io.EOF) {
			err = io.ErrUnexpectedEOF
		}
		return nil, err
	}
	return body, nil
}
