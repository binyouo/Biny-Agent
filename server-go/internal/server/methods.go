package server

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"time"

	"github.com/binyouo/Biny-Agent/server-go/internal/protocol"
	"github.com/binyouo/Biny-Agent/server-go/internal/usagescan"
)

const (
	methodHello      = "hello"
	methodPing       = "ping"
	methodCancel     = "cancel"
	methodShutdown   = "shutdown"
	methodUsageScan  = "usage.scan"
	methodDebugSleep = "debug.sleep"
)

// Handler implements one protocol method.
type Handler func(ctx context.Context, req protocol.Request) (any, error)

// builtinMethods is the method table. New methods are added here rather than
// to a switch in the dispatch loop.
func (s *Server) builtinMethods() map[string]method {
	table := []method{
		{name: methodHello, handle: s.handleHello},
		{name: methodPing, handle: s.handlePing},
		{name: methodCancel, handle: s.handleCancel},
		{name: methodShutdown, handle: s.handleShutdown, terminal: true},
		{name: methodUsageScan, handle: s.handleUsageScan},
	}
	if s.enableDebugMethods {
		table = append(table, method{name: methodDebugSleep, handle: s.handleDebugSleep})
	}
	methods := make(map[string]method, len(table))
	for _, m := range table {
		methods[m.name] = m
	}
	return methods
}

type helloResult struct {
	ProtocolVersion int      `json:"protocolVersion"`
	ServerVersion   string   `json:"serverVersion"`
	Methods         []string `json:"methods"`
}

func (s *Server) handleHello(ctx context.Context, req protocol.Request) (any, error) {
	fields, err := paramsObject(req.Params)
	if err != nil {
		return nil, err
	}
	version, err := requiredInt(fields, "protocolVersion")
	if err != nil {
		return nil, err
	}
	if _, err := requiredString(fields, "clientVersion"); err != nil {
		return nil, err
	}
	if version != protocol.Version {
		return nil, &fatalError{
			perr: protocol.NewError(
				protocol.CodeProtocolVersionMismatch,
				fmt.Sprintf("protocol version %d is not supported (server supports %d)", version, protocol.Version),
			),
			cause: ErrProtocolVersionMismatch,
		}
	}
	return helloResult{
		ProtocolVersion: protocol.Version,
		ServerVersion:   s.version,
		Methods:         s.methodNames(),
	}, nil
}

type pingResult struct {
	Pong bool `json:"pong"`
}

func (s *Server) handlePing(ctx context.Context, req protocol.Request) (any, error) {
	return pingResult{Pong: true}, nil
}

type cancelResult struct {
	Cancelled bool `json:"cancelled"`
}

func (s *Server) handleCancel(ctx context.Context, req protocol.Request) (any, error) {
	fields, err := paramsObject(req.Params)
	if err != nil {
		return nil, err
	}
	targetID, err := requiredString(fields, "targetId")
	if err != nil {
		return nil, err
	}
	if targetID == "" {
		return nil, protocol.InvalidRequest("params.targetId must be a non-empty string")
	}
	if targetID == req.ID {
		return cancelResult{Cancelled: false}, nil
	}

	s.mu.Lock()
	entry := s.inflight[targetID]
	shouldCancel := false
	if entry != nil && entry.ctx.Err() == nil && !entry.cancelled {
		entry.cancelled = true
		shouldCancel = true
	}
	s.mu.Unlock()

	if shouldCancel {
		entry.cancel(errRequestCancelled)
	}
	return cancelResult{Cancelled: shouldCancel}, nil
}

type shutdownResult struct{}

func (s *Server) handleShutdown(ctx context.Context, req protocol.Request) (any, error) {
	return shutdownResult{}, nil
}

type debugSleepResult struct {
	SleptMs int64 `json:"sleptMs"`
}

func (s *Server) handleDebugSleep(ctx context.Context, req protocol.Request) (any, error) {
	fields, err := paramsObject(req.Params)
	if err != nil {
		return nil, err
	}
	ms, err := requiredInt(fields, "ms")
	if err != nil {
		return nil, err
	}
	if ms < 0 {
		return nil, protocol.InvalidRequest("params.ms must be a non-negative integer")
	}

	timer := time.NewTimer(durationMs(ms))
	defer timer.Stop()
	select {
	case <-timer.C:
		return debugSleepResult{SleptMs: ms}, nil
	case <-ctx.Done():
		return nil, causeToError(context.Cause(ctx))
	}
}

func paramsObject(raw json.RawMessage) (map[string]json.RawMessage, error) {
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil || fields == nil {
		return nil, protocol.InvalidRequest("params must be an object")
	}
	return fields, nil
}

func requiredString(fields map[string]json.RawMessage, name string) (string, error) {
	raw, ok := fields[name]
	if !ok {
		return "", protocol.InvalidRequest(fmt.Sprintf("params.%s is required", name))
	}
	if isNull(raw) {
		return "", protocol.InvalidRequest(fmt.Sprintf("params.%s must be a string", name))
	}
	var value string
	if err := json.Unmarshal(raw, &value); err != nil {
		return "", protocol.InvalidRequest(fmt.Sprintf("params.%s must be a string", name))
	}
	return value, nil
}

func requiredInt(fields map[string]json.RawMessage, name string) (int64, error) {
	raw, ok := fields[name]
	if !ok {
		return 0, protocol.InvalidRequest(fmt.Sprintf("params.%s is required", name))
	}
	if isNull(raw) {
		return 0, protocol.InvalidRequest(fmt.Sprintf("params.%s must be an integer", name))
	}
	var value int64
	if err := json.Unmarshal(raw, &value); err != nil {
		return 0, protocol.InvalidRequest(fmt.Sprintf("params.%s must be an integer", name))
	}
	return value, nil
}

func isNull(raw json.RawMessage) bool {
	return bytes.Equal(bytes.TrimSpace(raw), []byte("null"))
}

func (s *Server) handleUsageScan(ctx context.Context, req protocol.Request) (any, error) {
	fields, err := paramsObject(req.Params)
	if err != nil {
		return nil, err
	}
	raw, ok := fields["contentBase64"]
	if !ok {
		return nil, protocol.InvalidRequest("params.contentBase64 is required")
	}
	if isNull(raw) {
		return nil, protocol.InvalidRequest("params.contentBase64 must be a string")
	}
	var encoded string
	if err := json.Unmarshal(raw, &encoded); err != nil {
		return nil, protocol.InvalidRequest("params.contentBase64 must be a string")
	}
	content, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil {
		return nil, protocol.InvalidRequest("params.contentBase64 is not valid base64")
	}
	result, err := usagescan.ScanContext(ctx, content)
	if err != nil {
		if ctx.Err() != nil {
			return nil, causeToError(context.Cause(ctx))
		}
		return nil, err
	}
	return result, nil
}
