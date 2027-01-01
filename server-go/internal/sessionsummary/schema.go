package sessionsummary

import "github.com/binyouo/Biny-Agent/server-go/internal/sessioncore"

type schemaKind int

const (
	kindAny schemaKind = iota
	kindString
	kindNonEmptyString
	kindBoolean
	kindLiteralString
	kindLiteralTrue
	kindLiteralOne
	kindEnum
	kindFiniteNumber
	kindNonNegativeFiniteNumber
	kindUnitIntervalNumber
	kindSafeInteger
	kindNonNegativeSafeInteger
	kindPositiveSafeInteger
	kindRecord
	kindArray
	kindObject
	kindUnion
)

type schema struct {
	kind    schemaKind
	enum    []string
	literal string
	item    *schema
	object  *objectSchema
	union   *unionSchema
}

type field struct {
	name      string
	schema    *schema
	optional  bool
	defaulted bool
}

type objectSchema struct {
	fields []field
	strict bool
	refine func(map[string]any) bool
}

type unionOption struct {
	key    string
	object *objectSchema
}

type unionSchema struct {
	discriminator string
	options       []unionOption
}

func fieldOf(name string, s *schema) field {
	return field{name: name, schema: s, optional: false}
}

func optionalFieldOf(name string, s *schema) field {
	return field{name: name, schema: s, optional: true}
}

func defaultFieldOf(name string, s *schema) field {
	return field{name: name, schema: s, optional: true, defaulted: true}
}

func (u *unionSchema) option(key string) *objectSchema {
	for i := range u.options {
		if u.options[i].key == key {
			return u.options[i].object
		}
	}
	return nil
}

func validateValue(value any, s *schema) bool {
	switch s.kind {
	case kindAny:
		return true
	case kindString:
		_, ok := value.(string)
		return ok
	case kindNonEmptyString:
		text, ok := value.(string)
		return ok && text != ""
	case kindBoolean:
		_, ok := value.(bool)
		return ok
	case kindLiteralString:
		text, ok := value.(string)
		return ok && text == s.literal
	case kindLiteralTrue:
		flag, ok := value.(bool)
		return ok && flag
	case kindLiteralOne:
		parsed, ok := sessioncore.ParseJSONFloat(value)
		return ok && parsed == 1
	case kindEnum:
		text, ok := value.(string)
		if !ok {
			return false
		}
		for _, candidate := range s.enum {
			if text == candidate {
				return true
			}
		}
		return false
	case kindFiniteNumber:
		_, ok := sessioncore.ParseJSONFloat(value)
		return ok
	case kindNonNegativeFiniteNumber:
		parsed, ok := sessioncore.ParseJSONFloat(value)
		return ok && parsed >= 0
	case kindUnitIntervalNumber:
		parsed, ok := sessioncore.ParseJSONFloat(value)
		return ok && parsed >= 0 && parsed <= 1
	case kindSafeInteger:
		_, ok := sessioncore.ParseSafeInteger(value)
		return ok
	case kindNonNegativeSafeInteger:
		parsed, ok := sessioncore.ParseSafeInteger(value)
		return ok && parsed >= 0
	case kindPositiveSafeInteger:
		parsed, ok := sessioncore.ParseSafeInteger(value)
		return ok && parsed >= 1
	case kindRecord:
		_, ok := value.(map[string]any)
		return ok
	case kindArray:
		items, ok := value.([]any)
		if !ok {
			return false
		}
		for _, item := range items {
			if !validateValue(item, s.item) {
				return false
			}
		}
		return true
	case kindObject:
		return validateObject(value, s.object)
	case kindUnion:
		object, ok := value.(map[string]any)
		if !ok {
			return false
		}
		discriminator, ok := object[s.union.discriminator].(string)
		if !ok {
			return false
		}
		option := s.union.option(discriminator)
		if option == nil {
			return false
		}
		return validateObject(value, option)
	default:
		return false
	}
}

func validateObject(value any, s *objectSchema) bool {
	object, ok := value.(map[string]any)
	if !ok {
		return false
	}
	for i := range s.fields {
		f := &s.fields[i]
		fieldValue, present := object[f.name]
		if !present {
			if f.optional {
				continue
			}
			return false
		}
		if !validateValue(fieldValue, f.schema) {
			return false
		}
	}
	if s.strict {
		for key := range object {
			known := false
			for i := range s.fields {
				if s.fields[i].name == key {
					known = true
					break
				}
			}
			if !known {
				return false
			}
		}
	}
	if s.refine != nil && !s.refine(object) {
		return false
	}
	return true
}
