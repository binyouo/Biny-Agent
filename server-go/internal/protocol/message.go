package protocol

import (
	"bytes"
	"encoding/json"
)

// Request is a decoded protocol v1 request.
type Request struct {
	ID         string          `json:"id"`
	Method     string          `json:"method"`
	Params     json.RawMessage `json:"params,omitempty"`
	DeadlineMs *int64          `json:"deadlineMs,omitempty"`
}

// Response is a protocol v1 response. Success responses carry result, failure
// responses carry error.
type Response struct {
	ID     string          `json:"id"`
	OK     bool            `json:"ok"`
	Result json.RawMessage `json:"result,omitempty"`
	Error  *Error          `json:"error,omitempty"`
}

// NewSuccess builds a success response. The result is normalized and must
// encode to a JSON object; otherwise ErrResultNotObject (or an encoding error)
// is returned and no success response is built.
func NewSuccess(id string, result any) (Response, error) {
	data, err := PrepareResult(result)
	if err != nil {
		return Response{}, err
	}
	return Response{ID: id, OK: true, Result: data}, nil
}

// NewFailure builds an error response.
func NewFailure(id, code, message string) Response {
	return Response{ID: id, OK: false, Error: NewError(code, message)}
}

// ParseRequest validates a raw frame body as a request. On failure the
// returned Request still carries ID when it could be extracted, so the caller
// can echo it in the error response.
func ParseRequest(body []byte) (Request, *Error) {
	var req Request
	if !json.Valid(body) {
		return req, NewError(CodeInvalidJSON, "request is not valid JSON")
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(body, &fields); err != nil || fields == nil {
		return req, InvalidRequest("request must be a JSON object")
	}

	rawID, ok := fields["id"]
	if !ok {
		return req, InvalidRequest("id is required")
	}
	if isNull(rawID) || json.Unmarshal(rawID, &req.ID) != nil {
		return req, InvalidRequest("id must be a string")
	}
	if req.ID == "" {
		return req, InvalidRequest("id must be non-empty")
	}

	rawMethod, ok := fields["method"]
	if !ok {
		return req, InvalidRequest("method is required")
	}
	if isNull(rawMethod) || json.Unmarshal(rawMethod, &req.Method) != nil {
		return req, InvalidRequest("method must be a string")
	}
	if req.Method == "" {
		return req, InvalidRequest("method must be non-empty")
	}

	if raw, ok := fields["params"]; ok {
		trimmed := bytes.TrimSpace(raw)
		if len(trimmed) == 0 || trimmed[0] != '{' {
			return req, InvalidRequest("params must be an object")
		}
		req.Params = raw
	} else {
		req.Params = json.RawMessage("{}")
	}

	if raw, ok := fields["deadlineMs"]; ok {
		if isNull(raw) {
			return req, InvalidRequest("deadlineMs must be a positive integer")
		}
		var deadline int64
		if err := json.Unmarshal(raw, &deadline); err != nil || deadline <= 0 {
			return req, InvalidRequest("deadlineMs must be a positive integer")
		}
		req.DeadlineMs = &deadline
	}

	return req, nil
}

func isNull(raw json.RawMessage) bool {
	return bytes.Equal(bytes.TrimSpace(raw), []byte("null"))
}
