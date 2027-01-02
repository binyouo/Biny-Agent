package server

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"time"

	"github.com/binyouo/Biny-Agent/server-go/internal/protocol"
	"github.com/binyouo/Biny-Agent/server-go/internal/readpage"
	"github.com/binyouo/Biny-Agent/server-go/internal/searchproject"
	"github.com/binyouo/Biny-Agent/server-go/internal/sessionmessages"
	"github.com/binyouo/Biny-Agent/server-go/internal/sessionsummary"
	"github.com/binyouo/Biny-Agent/server-go/internal/usagescan"
	"github.com/binyouo/Biny-Agent/server-go/internal/workspacescan"
)

const (
	methodHello             = "hello"
	methodPing              = "ping"
	methodCancel            = "cancel"
	methodShutdown          = "shutdown"
	methodUsageScan         = "usage.scan"
	methodWorkspaceScan     = "workspace.scan"
	methodWorkspaceSnapshot = "workspace.snapshot"
	methodSearchProject     = "search.project"
	methodReadPage          = "read.page"
	methodSessionSummary    = "session.summary"
	methodSessionMessages   = "session.messages"
	methodDebugSleep        = "debug.sleep"
)

const (
	usageScanRevision         = 1
	workspaceScanRevision     = 1
	workspaceSnapshotRevision = 1
	searchProjectRevision     = 2
	readPageRevision          = 1
	sessionSummaryRevision    = 1
	sessionMessagesRevision   = 1
)

// Handler implements one protocol method.
type Handler func(ctx context.Context, req protocol.Request) (any, error)

// builtinMethod registers a protocol built-in; built-ins never appear in hello revisions.
func builtinMethod(name string, handle Handler) method {
	return method{name: name, handle: handle}
}

// businessMethod registers a business method together with its protocol revision.
// buildMethodTable rejects a business method whose revision is not positive.
func businessMethod(name string, revision int, handle Handler) method {
	return method{name: name, handle: handle, business: true, revision: revision}
}

// builtinMethods is the method table. New methods are added here rather than
// to a switch in the dispatch loop. Revisions live next to registrations so a
// business method cannot be added without one.
func (s *Server) builtinMethods() (map[string]method, error) {
	shutdown := builtinMethod(methodShutdown, s.handleShutdown)
	shutdown.terminal = true
	table := []method{
		builtinMethod(methodHello, s.handleHello),
		builtinMethod(methodPing, s.handlePing),
		builtinMethod(methodCancel, s.handleCancel),
		shutdown,
		businessMethod(methodUsageScan, usageScanRevision, s.handleUsageScan),
		businessMethod(methodWorkspaceScan, workspaceScanRevision, s.handleWorkspaceScan),
		businessMethod(methodWorkspaceSnapshot, workspaceSnapshotRevision, s.handleWorkspaceSnapshot),
		businessMethod(methodSearchProject, searchProjectRevision, s.handleSearchProject),
		businessMethod(methodReadPage, readPageRevision, s.handleReadPage),
		businessMethod(methodSessionSummary, sessionSummaryRevision, s.handleSessionSummary),
		businessMethod(methodSessionMessages, sessionMessagesRevision, s.handleSessionMessages),
	}
	if s.enableDebugMethods {
		table = append(table, builtinMethod(methodDebugSleep, s.handleDebugSleep))
	}
	return buildMethodTable(table)
}

func buildMethodTable(table []method) (map[string]method, error) {
	methods := make(map[string]method, len(table))
	for _, m := range table {
		if m.name == "" {
			return nil, fmt.Errorf("method name must not be empty")
		}
		if m.handle == nil {
			return nil, fmt.Errorf("method %q has no handler", m.name)
		}
		if m.business {
			if m.revision <= 0 {
				return nil, fmt.Errorf("business method %q must declare a positive revision", m.name)
			}
		} else if m.revision != 0 {
			return nil, fmt.Errorf("built-in method %q must not declare a revision", m.name)
		}
		if _, exists := methods[m.name]; exists {
			return nil, fmt.Errorf("method %q is registered twice", m.name)
		}
		methods[m.name] = m
	}
	return methods, nil
}

type helloResult struct {
	ProtocolVersion int            `json:"protocolVersion"`
	ServerVersion   string         `json:"serverVersion"`
	Methods         []string       `json:"methods"`
	Revisions       map[string]int `json:"revisions"`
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
		Revisions:       s.methodRevisions(),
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

func (s *Server) handleWorkspaceScan(ctx context.Context, req protocol.Request) (any, error) {
	return runWorkspaceScan(ctx, req, workspacescan.Scan)
}

func (s *Server) handleWorkspaceSnapshot(ctx context.Context, req protocol.Request) (any, error) {
	return runWorkspaceScan(ctx, req, workspacescan.ScanWithSnapshots)
}

func runWorkspaceScan[T any](ctx context.Context, req protocol.Request, scan func(context.Context, workspacescan.Request) (T, error)) (any, error) {
	request, err := workspacescan.ParseParams(req.Params)
	if err != nil {
		return nil, err
	}
	result, err := scan(ctx, request)
	if err != nil {
		if ctx.Err() != nil {
			return nil, causeToError(context.Cause(ctx))
		}
		return nil, err
	}
	return result, nil
}

func (s *Server) handleSearchProject(ctx context.Context, req protocol.Request) (any, error) {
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
	result, err := searchproject.Project(ctx, content)
	if err != nil {
		if ctx.Err() != nil {
			return nil, causeToError(context.Cause(ctx))
		}
		return nil, err
	}
	return result, nil
}

func (s *Server) handleReadPage(ctx context.Context, req protocol.Request) (any, error) {
	result, err := readpage.Handle(ctx, req.Params)
	if err != nil {
		return nil, err
	}
	return result, nil
}

func (s *Server) handleSessionSummary(ctx context.Context, req protocol.Request) (any, error) {
	result, err := sessionsummary.Handle(ctx, req.Params)
	if err != nil {
		if ctx.Err() != nil {
			return nil, causeToError(context.Cause(ctx))
		}
		return nil, err
	}
	return result, nil
}

func (s *Server) handleSessionMessages(ctx context.Context, req protocol.Request) (any, error) {
	result, err := sessionmessages.Handle(ctx, req.Params)
	if err != nil {
		if ctx.Err() != nil {
			return nil, causeToError(context.Cause(ctx))
		}
		return nil, err
	}
	return result, nil
}
