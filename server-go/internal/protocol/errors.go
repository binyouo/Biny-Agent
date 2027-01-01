// Package protocol defines the biny-server v1 wire messages and error codes.
package protocol

import "fmt"

// Version is the only protocol version supported by this server.
const Version = 1

// Error codes. Each cause keeps its own code.
const (
	CodeProtocolVersionMismatch     = "protocol_version_mismatch"
	CodeHandshakeRequired           = "handshake_required"
	CodeMethodNotFound              = "method_not_found"
	CodeInvalidRequest              = "invalid_request"
	CodeInvalidJSON                 = "invalid_json"
	CodeInternal                    = "internal"
	CodeFrameTooLarge               = "frame_too_large"
	CodeCancelled                   = "cancelled"
	CodeDeadlineExceeded            = "deadline_exceeded"
	CodeUnsupportedLoneSurrogate    = "unsupported_lone_surrogate"
	CodeUnsupportedNestingDepth     = "unsupported_nesting_depth"
	CodeUnsupportedProtoKey         = "unsupported_proto_key"
	CodeUnsupportedNumberNotation   = "unsupported_number_notation"
	CodeUnsupportedTimestampFormat  = "unsupported_timestamp_format"
	CodeUnsupportedGlob             = "unsupported_glob"
	CodeUnsupportedFilenameEncoding = "unsupported_filename_encoding"
	CodeUnsupportedInvalidEvent     = "unsupported_invalid_event"
	CodeUnsupportedFileTail         = "unsupported_file_tail"
)

// Connection-level errors use an empty response id. The client treats an
// error response with id "" as connection-level: it fails all in-flight
// requests and closes the connection. The server emits id "" for invalid_json,
// frame_too_large, and duplicate in-flight id invalid_request responses.

// Error is both a protocol error payload and a Go error.
type Error struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func (e *Error) Error() string {
	if e == nil {
		return "<nil>"
	}
	return fmt.Sprintf("%s: %s", e.Code, e.Message)
}

// NewError builds a protocol error with an explicit code.
func NewError(code, message string) *Error {
	return &Error{Code: code, Message: message}
}

// InvalidRequest builds an invalid_request error.
func InvalidRequest(message string) *Error {
	return NewError(CodeInvalidRequest, message)
}
