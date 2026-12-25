// Package settings 是设置中心：导航、搜索、草稿与保存，以及全部设置页面。
// 业务规则在适配器里，这里只保存草稿并按桌面接口的格式提交。
package settings

import (
	"encoding/json"
	"maps"
	"math"
	"reflect"
	"slices"
	"strings"
)

// doc 是一份按路径读写的 JSON 内容。界面不认识的字段原样保留，保存时不会丢失；缺少的键表示省略，nil 表示 null，发送时同样如此。
type doc = map[string]any

// at 沿路径取值，中途缺失时为 nil。
func at(value any, path ...string) any {
	for _, key := range path {
		fields, ok := value.(doc)
		if !ok {
			return nil
		}
		value = fields[key]
	}
	return value
}

func has(value any, path ...string) bool {
	last := len(path) - 1
	fields, ok := at(value, path[:last]...).(doc)
	if ok {
		_, ok = fields[path[last]]
	}
	return ok
}

func str(value any, path ...string) string {
	text, _ := at(value, path...).(string)
	return text
}

func num(value any, path ...string) float64 {
	number, _ := at(value, path...).(float64)
	return number
}

func yes(value any, path ...string) bool {
	on, _ := at(value, path...).(bool)
	return on
}

func list(value any, path ...string) []any {
	items, _ := at(value, path...).([]any)
	return items
}

func fields(value any, path ...string) doc {
	content, _ := at(value, path...).(doc)
	return content
}

func texts(value any, path ...string) []string {
	var found []string
	for _, item := range list(value, path...) {
		if text, ok := item.(string); ok {
			found = append(found, text)
		}
	}
	return found
}

// put 返回改动一处后的副本，原值不变。
func put(base doc, value any, path ...string) doc {
	next := maps.Clone(base)
	if next == nil {
		next = doc{}
	}
	if len(path) > 1 {
		value = put(fields(base, path[0]), value, path[1:]...)
	}
	next[path[0]] = value
	return next
}

// drop 返回删去一个键后的副本。
func drop(base doc, path ...string) doc {
	if !has(base, path...) {
		return base
	}
	if len(path) > 1 {
		return put(base, drop(fields(base, path[0]), path[1:]...), path[0])
	}
	next := maps.Clone(base)
	delete(next, path[0])
	return next
}

// plain 把任意值变成 JSON 的基本类型，之后可以用 at、put 处理。
func plain(value any) any {
	body, err := json.Marshal(value)
	if err != nil {
		return nil
	}
	var out any
	_ = json.Unmarshal(body, &out)
	return out
}

// as 把 JSON 内容解码成具体结构，格式不符的字段取零值。
func as[T any](value any) T {
	var out T
	if body, err := json.Marshal(value); err == nil {
		_ = json.Unmarshal(body, &out)
	}
	return out
}

func same(a, b any) bool { return reflect.DeepEqual(a, b) }

func whole(value float64) bool { return value == math.Trunc(value) && !math.IsInf(value, 0) }

func within(value, low, high float64) bool { return value >= low && value <= high }

func contains(items []any, value string) bool { return slices.Contains(items, any(value)) }

// list 的元素必须是 any，字符串切片在写回前先转换。
func anys[T any](items []T) []any {
	next := make([]any, len(items))
	for i, item := range items {
		next[i] = item
	}
	return next
}

func blank(text string) bool { return strings.TrimSpace(text) == "" }
