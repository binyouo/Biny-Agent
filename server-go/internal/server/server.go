// Package server implements the biny-server protocol v1 loop over stdio.
package server

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"math"
	"os"
	"slices"
	"sync"
	"time"

	"github.com/binyouo/Biny-Agent/server-go/internal/frame"
	"github.com/binyouo/Biny-Agent/server-go/internal/protocol"
)

const (
	// defaultShutdownWait bounds how long shutdown/EOF waits for in-flight
	// handlers to unwind after cancellation.
	defaultShutdownWait = 2 * time.Second

	// maxDurationMs keeps time.Duration conversions from overflowing.
	maxDurationMs = int64(math.MaxInt64) / int64(time.Millisecond)
)

var (
	// ErrProtocolVersionMismatch is returned when hello names another version.
	ErrProtocolVersionMismatch = errors.New("protocol version mismatch")
	// ErrFrameTooLarge is returned after a frame_too_large error response.
	ErrFrameTooLarge = errors.New("frame too large")
)

var (
	errRequestCancelled = errors.New("request cancelled")
	errRequestDeadline  = errors.New("request deadline exceeded")
)

// Options configures a Server. Zero values fall back to stdio and "dev".
type Options struct {
	In                 io.Reader
	Out                io.Writer
	Err                io.Writer
	Version            string
	EnableDebugMethods bool
}

type method struct {
	name     string
	handle   Handler
	terminal bool // exit 0 after the success response has been written
	business bool
	revision int
}

type inflightRequest struct {
	ctx       context.Context
	cancel    context.CancelCauseFunc
	cancelled bool
}

type frameResult struct {
	body []byte
	err  error
}

// Server serves protocol v1 over the configured streams.
type Server struct {
	in                 io.Reader
	out                io.Writer
	log                *log.Logger
	version            string
	enableDebugMethods bool
	methods            map[string]method

	// handshaked is touched only by the frame loop.
	handshaked bool

	writeMu sync.Mutex

	mu       sync.Mutex
	closing  bool
	inflight map[string]*inflightRequest

	wg            sync.WaitGroup
	shutdownCh    chan struct{}
	shutdownOnce  sync.Once
	fatalCh       chan error
	readerStop    chan struct{}
	readerStopOne sync.Once
}

// New creates a Server. Call Serve to run it. Invalid method registrations
// (for example a business method without a positive revision) fail here.
func New(opts Options) (*Server, error) {
	if opts.In == nil {
		opts.In = os.Stdin
	}
	if opts.Out == nil {
		opts.Out = os.Stdout
	}
	if opts.Err == nil {
		opts.Err = os.Stderr
	}
	if opts.Version == "" {
		opts.Version = "dev"
	}
	s := &Server{
		in:                 opts.In,
		out:                opts.Out,
		log:                log.New(opts.Err, "biny-server: ", log.LstdFlags),
		version:            opts.Version,
		enableDebugMethods: opts.EnableDebugMethods,
		inflight:           make(map[string]*inflightRequest),
		shutdownCh:         make(chan struct{}),
		fatalCh:            make(chan error, 1),
		readerStop:         make(chan struct{}),
	}
	methods, err := s.builtinMethods()
	if err != nil {
		return nil, err
	}
	s.methods = methods
	return s, nil
}

// Serve runs the read/dispatch loop until shutdown, stdin EOF, or a fatal
// protocol error. A nil return means a clean exit with code 0.
func (s *Server) Serve(ctx context.Context) error {
	if ctx == nil {
		ctx = context.Background()
	}
	defer s.stopReader()

	frames := make(chan frameResult, 1)
	go s.readFrames(frames)

	for {
		select {
		case <-ctx.Done():
			s.beginClosing()
			return ctx.Err()
		case <-s.shutdownCh:
			s.beginClosing()
			return nil
		case fatal := <-s.fatalCh:
			s.beginClosing()
			return fatal
		case res := <-frames:
			if res.err != nil {
				if errors.Is(res.err, frame.ErrTooLarge) {
					s.writeError("", protocol.CodeFrameTooLarge, fmt.Sprintf("frame exceeds %d bytes", frame.MaxBytes))
					s.beginClosing()
					return fmt.Errorf("%w: %v", ErrFrameTooLarge, res.err)
				}
				if isInputEOF(res.err) {
					s.beginClosing()
					return nil
				}
				s.beginClosing()
				return res.err
			}
			if fatal := s.handleFrame(ctx, res.body); fatal != nil {
				s.beginClosing()
				return fatal
			}
		}
	}
}

func isInputEOF(err error) bool {
	return errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) || errors.Is(err, io.ErrClosedPipe)
}

func (s *Server) readFrames(out chan<- frameResult) {
	for {
		body, err := frame.Read(s.in)
		select {
		case out <- frameResult{body: body, err: err}:
		case <-s.readerStop:
			return
		}
		if err != nil {
			return
		}
	}
}

func (s *Server) stopReader() {
	s.readerStopOne.Do(func() { close(s.readerStop) })
}

func (s *Server) handleFrame(parent context.Context, body []byte) error {
	// A shutdown response may already have been written; do not start work on
	// frames that were read at the same time.
	select {
	case <-s.shutdownCh:
		return nil
	default:
	}

	req, perr := protocol.ParseRequest(body)
	if perr != nil {
		s.writeError(req.ID, perr.Code, perr.Message)
		return nil
	}

	if !s.handshaked {
		if req.Method != methodHello {
			s.writeError(req.ID, protocol.CodeHandshakeRequired, "hello handshake is required first")
			return nil
		}
		return s.processHello(parent, req)
	}
	if req.Method == methodHello {
		s.writeError(req.ID, protocol.CodeInvalidRequest, "handshake already completed")
		return nil
	}

	m, ok := s.methods[req.Method]
	if !ok {
		s.writeError(req.ID, protocol.CodeMethodNotFound, fmt.Sprintf("method %q not found", req.Method))
		return nil
	}
	s.dispatch(parent, req, m)
	return nil
}

// processHello runs synchronously so a pipelined request sent right after
// hello sees the completed handshake state.
func (s *Server) processHello(parent context.Context, req protocol.Request) error {
	m := s.methods[methodHello]
	ctx, _, cleanup := s.requestContext(parent, req)
	defer cleanup()

	result, err := m.handle(ctx, req)
	if err == nil {
		if cause := context.Cause(ctx); cause != nil {
			err = causeToError(cause)
		}
	}
	if err != nil {
		code, message, fatal := classifyError(err, s.log)
		s.writeError(req.ID, code, message)
		return fatal
	}
	s.handshaked = true
	s.writeSuccess(methodHello, req.ID, result)
	return nil
}

func (s *Server) dispatch(parent context.Context, req protocol.Request, m method) {
	ctx, cancel, cleanup := s.requestContext(parent, req)
	entry := &inflightRequest{ctx: ctx, cancel: cancel}

	s.mu.Lock()
	if s.closing {
		s.mu.Unlock()
		cleanup()
		return
	}
	if _, exists := s.inflight[req.ID]; exists {
		s.mu.Unlock()
		cleanup()
		// 用空 id 回复：用原 id 会被客户端认到仍在途的前一条请求上。
		// 空 id 是连接级错误，客户端会失败全部在途请求并关闭连接。
		s.writeError("", protocol.CodeInvalidRequest, fmt.Sprintf("request id %q is already in flight", req.ID))
		return
	}
	s.inflight[req.ID] = entry
	s.mu.Unlock()

	s.wg.Add(1)
	go func() {
		defer s.wg.Done()
		defer cleanup()
		defer func() {
			s.mu.Lock()
			if s.inflight[req.ID] == entry {
				delete(s.inflight, req.ID)
			}
			s.mu.Unlock()
		}()

		result, err := s.callHandler(ctx, m, req)
		if err == nil {
			if cause := context.Cause(ctx); cause != nil {
				err = causeToError(cause)
			}
		}
		if err != nil {
			code, message, fatal := classifyError(err, s.log)
			s.writeError(req.ID, code, message)
			if fatal != nil {
				s.signalFatal(fatal)
			}
			return
		}
		s.writeSuccess(m.name, req.ID, result)
		if m.terminal {
			s.signalShutdown()
		}
	}()
}

func (s *Server) callHandler(ctx context.Context, m method, req protocol.Request) (result any, err error) {
	defer func() {
		if recovered := recover(); recovered != nil {
			s.log.Printf("handler %s panicked: %v", m.name, recovered)
			err = fmt.Errorf("handler %s panicked: %v", m.name, recovered)
		}
	}()
	return m.handle(ctx, req)
}

func (s *Server) requestContext(parent context.Context, req protocol.Request) (context.Context, context.CancelCauseFunc, func()) {
	base := parent
	var timeoutCancel context.CancelFunc
	if req.DeadlineMs != nil {
		base, timeoutCancel = context.WithTimeoutCause(parent, durationMs(*req.DeadlineMs), errRequestDeadline)
	}
	ctx, cancel := context.WithCancelCause(base)
	cleanup := func() {
		cancel(context.Canceled)
		if timeoutCancel != nil {
			timeoutCancel()
		}
	}
	return ctx, cancel, cleanup
}

func durationMs(ms int64) time.Duration {
	if ms < 0 {
		ms = 0
	}
	if ms > maxDurationMs {
		ms = maxDurationMs
	}
	return time.Duration(ms) * time.Millisecond
}

func causeToError(cause error) error {
	switch {
	case cause == nil:
		return nil
	case errors.Is(cause, errRequestDeadline), errors.Is(cause, context.DeadlineExceeded):
		return protocol.NewError(protocol.CodeDeadlineExceeded, "request deadline exceeded")
	case errors.Is(cause, errRequestCancelled), errors.Is(cause, context.Canceled):
		return protocol.NewError(protocol.CodeCancelled, "request cancelled")
	default:
		return protocol.NewError(protocol.CodeInternal, "request failed")
	}
}

type fatalError struct {
	perr  *protocol.Error
	cause error
}

func (e *fatalError) Error() string { return e.perr.Error() }

func (e *fatalError) Unwrap() error { return e.perr }

func classifyError(err error, logger *log.Logger) (code, message string, fatal error) {
	var fe *fatalError
	if errors.As(err, &fe) {
		return fe.perr.Code, fe.perr.Message, fe.cause
	}
	var perr *protocol.Error
	if errors.As(err, &perr) {
		return perr.Code, perr.Message, nil
	}
	if logger != nil {
		logger.Printf("internal error: %v", err)
	}
	return protocol.CodeInternal, "internal server error", nil
}

func (s *Server) writeSuccess(methodName, id string, result any) {
	resp, err := protocol.NewSuccess(id, result)
	if err != nil {
		if errors.Is(err, protocol.ErrResultNotObject) {
			s.writeError(id, protocol.CodeInternal, fmt.Sprintf("method %s returned a non-object result", methodName))
			return
		}
		s.log.Printf("encode result for method %s: %v", methodName, err)
		s.writeError(id, protocol.CodeInternal, fmt.Sprintf("method %s returned an unencodable result", methodName))
		return
	}
	s.write(resp)
}

func (s *Server) writeError(id, code, message string) {
	s.write(protocol.NewFailure(id, code, message))
}

func (s *Server) write(resp protocol.Response) {
	data, err := frame.Encode(resp)
	if err != nil {
		if errors.Is(err, frame.ErrTooLarge) {
			s.log.Printf("response for %q exceeds the frame limit", idForLog(resp.ID))
			fallback, fallbackErr := frame.Encode(protocol.NewFailure(resp.ID, protocol.CodeFrameTooLarge, "response exceeds maximum frame size"))
			if fallbackErr != nil {
				return
			}
			data = fallback
		} else {
			s.log.Printf("encode response for %q: %v", idForLog(resp.ID), err)
			fallback, fallbackErr := frame.Encode(protocol.NewFailure(resp.ID, protocol.CodeInternal, "internal server error"))
			if fallbackErr != nil {
				return
			}
			data = fallback
		}
	}

	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	if s.isClosing() {
		return
	}
	if err := frame.WriteEncoded(s.out, data); err != nil {
		s.log.Printf("write response for %q: %v", idForLog(resp.ID), err)
		s.signalShutdown()
	}
}

func idForLog(id string) string {
	if id == "" {
		return "<empty>"
	}
	return id
}

func (s *Server) isClosing() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.closing
}

func (s *Server) signalShutdown() {
	s.shutdownOnce.Do(func() { close(s.shutdownCh) })
}

func (s *Server) signalFatal(err error) {
	select {
	case s.fatalCh <- err:
	default:
	}
}

// beginClosing stops new frames, suppresses further responses, cancels all
// in-flight requests, and waits a bounded time for their goroutines.
func (s *Server) beginClosing() {
	s.mu.Lock()
	if s.closing {
		s.mu.Unlock()
		return
	}
	s.closing = true
	cancels := make([]context.CancelCauseFunc, 0, len(s.inflight))
	for _, entry := range s.inflight {
		entry.cancelled = true
		cancels = append(cancels, entry.cancel)
	}
	s.mu.Unlock()

	for _, cancel := range cancels {
		cancel(errRequestCancelled)
	}

	done := make(chan struct{})
	go func() {
		s.wg.Wait()
		close(done)
	}()
	timer := time.NewTimer(defaultShutdownWait)
	defer timer.Stop()
	select {
	case <-done:
	case <-timer.C:
		s.log.Printf("timed out after %s waiting for in-flight requests", defaultShutdownWait)
	}
}

// methodNames returns registered method names in deterministic order.
func (s *Server) methodNames() []string {
	names := make([]string, 0, len(s.methods))
	for name := range s.methods {
		names = append(names, name)
	}
	slices.Sort(names)
	return names
}

// methodRevisions returns business method revisions for the hello result.
// Built-in protocol methods are deliberately excluded.
func (s *Server) methodRevisions() map[string]int {
	revisions := make(map[string]int)
	for name, m := range s.methods {
		if m.business {
			revisions[name] = m.revision
		}
	}
	return revisions
}
