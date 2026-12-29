package protocol

import (
	"bytes"
	"encoding"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
)

// ErrResultNotObject means a handler result encoded to null, an array, or a
// scalar instead of a JSON object.
var ErrResultNotObject = errors.New("result is not a JSON object")

const maxNormalizeDepth = 64

// PrepareResult normalizes nil slices and maps inside result to empty
// collections, encodes it, and requires the encoded value to be a JSON object.
func PrepareResult(result any) (json.RawMessage, error) {
	if result == nil {
		return json.RawMessage("{}"), nil
	}
	normalized := normalizeValue(reflect.ValueOf(result), 0)
	var buffer bytes.Buffer
	encoder := json.NewEncoder(&buffer)
	if err := encoder.Encode(normalized.Interface()); err != nil {
		return nil, fmt.Errorf("encode result: %w", err)
	}
	data := bytes.TrimSpace(buffer.Bytes())
	if len(data) == 0 || data[0] != '{' {
		return nil, fmt.Errorf("%w: got %s", ErrResultNotObject, jsonKind(data))
	}
	out := make(json.RawMessage, len(data))
	copy(out, data)
	return out, nil
}

func jsonKind(data []byte) string {
	if len(data) == 0 {
		return "empty value"
	}
	switch data[0] {
	case 'n':
		return "null"
	case '[':
		return "array"
	case '"':
		return "string"
	case 't', 'f':
		return "boolean"
	default:
		return "number"
	}
}

func normalizeValue(value reflect.Value, depth int) reflect.Value {
	if !value.IsValid() || depth > maxNormalizeDepth {
		return value
	}
	// Keep types with their own JSON encoding (notably json.RawMessage) intact:
	// raw payloads may intentionally contain null.
	if value.CanInterface() {
		if _, ok := value.Interface().(json.Marshaler); ok {
			return value
		}
		if _, ok := value.Interface().(encoding.TextMarshaler); ok {
			return value
		}
	}

	switch value.Kind() {
	case reflect.Interface:
		if value.IsNil() {
			return value
		}
		inner := normalizeValue(value.Elem(), depth+1)
		if inner.IsValid() && inner.Type().AssignableTo(value.Type()) {
			out := reflect.New(value.Type()).Elem()
			out.Set(inner)
			return out
		}
		return value

	case reflect.Pointer:
		if value.IsNil() {
			return value
		}
		inner := normalizeValue(value.Elem(), depth+1)
		if !inner.IsValid() || !inner.Type().AssignableTo(value.Type().Elem()) {
			return value
		}
		out := reflect.New(value.Type().Elem())
		out.Elem().Set(inner)
		return out

	case reflect.Struct:
		out := reflect.New(value.Type()).Elem()
		out.Set(value)
		for i := 0; i < value.NumField(); i++ {
			field := out.Field(i)
			if !field.CanSet() {
				continue
			}
			normalized := normalizeValue(value.Field(i), depth+1)
			if normalized.IsValid() && normalized.Type().AssignableTo(field.Type()) {
				field.Set(normalized)
			}
		}
		return out

	case reflect.Slice:
		if value.Type().Elem().Kind() == reflect.Uint8 {
			// []byte encodes as a string, not an array; leave it untouched.
			return value
		}
		if value.IsNil() {
			return reflect.MakeSlice(value.Type(), 0, 0)
		}
		out := reflect.MakeSlice(value.Type(), value.Len(), value.Len())
		for i := 0; i < value.Len(); i++ {
			normalized := normalizeValue(value.Index(i), depth+1)
			if normalized.IsValid() && normalized.Type().AssignableTo(out.Index(i).Type()) {
				out.Index(i).Set(normalized)
			} else {
				out.Index(i).Set(value.Index(i))
			}
		}
		return out

	case reflect.Array:
		out := reflect.New(value.Type()).Elem()
		out.Set(value)
		for i := 0; i < value.Len(); i++ {
			normalized := normalizeValue(value.Index(i), depth+1)
			if normalized.IsValid() && normalized.Type().AssignableTo(out.Index(i).Type()) {
				out.Index(i).Set(normalized)
			}
		}
		return out

	case reflect.Map:
		if value.IsNil() {
			return reflect.MakeMap(value.Type())
		}
		out := reflect.MakeMapWithSize(value.Type(), value.Len())
		iter := value.MapRange()
		for iter.Next() {
			normalized := normalizeValue(iter.Value(), depth+1)
			if !normalized.IsValid() || !normalized.Type().AssignableTo(value.Type().Elem()) {
				normalized = iter.Value()
			}
			out.SetMapIndex(iter.Key(), normalized)
		}
		return out

	default:
		return value
	}
}
