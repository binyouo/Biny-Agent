package sessionsummary

import (
	"encoding/json"

	"github.com/binyouo/Biny-Agent/server-go/internal/sessionfile"
)

// DirIdentity is one canonical directory identity sent by TypeScript from
// SessionStorageLocation (workspace, global, globalSessions, sessions).
type DirIdentity = sessionfile.DirIdentity

// Request is a validated session.summary request.
type Request = sessionfile.Request

// FileIdentity is the initial fstat snapshot returned with the summary.
type FileIdentity = sessionfile.FileIdentity

const (
	MaxFileBytes      = sessionfile.MaxFileBytes
	MaxEventLineBytes = sessionfile.MaxEventLineBytes
)

// Existing reason codes shared with read.page and search.project.
const (
	CodeUnsupportedPlatform        = sessionfile.CodeUnsupportedPlatform
	CodeUnsupportedLoneSurrogate   = sessionfile.CodeUnsupportedLoneSurrogate
	CodeUnsupportedPath            = sessionfile.CodeUnsupportedPath
	CodeUnsupportedFileAccess      = sessionfile.CodeUnsupportedFileAccess
	CodeUnsupportedFileBinding     = sessionfile.CodeUnsupportedFileBinding
	CodeUnsupportedFileSize        = sessionfile.CodeUnsupportedFileSize
	CodeUnsupportedFileTail        = sessionfile.CodeUnsupportedFileTail
	CodeUnsupportedLineLength      = sessionfile.CodeUnsupportedLineLength
	CodeUnsupportedNestingDepth    = sessionfile.CodeUnsupportedNestingDepth
	CodeUnsupportedProtoKey        = sessionfile.CodeUnsupportedProtoKey
	CodeUnsupportedNumberNotation  = sessionfile.CodeUnsupportedNumberNotation
	CodeUnsupportedTimestampFormat = sessionfile.CodeUnsupportedTimestampFormat
	CodeUnsupportedInvalidEvent    = sessionfile.CodeUnsupportedInvalidEvent
	CodeUnsupportedFileChange      = sessionfile.CodeUnsupportedFileChange
)

func ParseParams(raw json.RawMessage) (Request, error) {
	return sessionfile.ParseParams(raw, "session.summary")
}
