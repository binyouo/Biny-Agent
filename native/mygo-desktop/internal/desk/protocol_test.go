package desk

import (
	"encoding/json"
	"errors"
	"fmt"
	"go/ast"
	"go/constant"
	"go/importer"
	"go/parser"
	"go/token"
	"go/types"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
)

// shape 是 testdata/protocol.json 里的一个类型。kind 为 string、number、boolean、bytes、null、void、unknown、enum、array、map、fields 或 union。
type shape struct {
	kind   string
	values []string
	inner  *shape
	fields map[string]field
	parts  []*shape
	ref    string
}

type field struct {
	shape    *shape
	optional bool
}

func (s *shape) UnmarshalJSON(body []byte) error {
	var name string
	if json.Unmarshal(body, &name) == nil {
		s.kind = name
		if ref, ok := strings.CutPrefix(name, "#"); ok {
			s.kind, s.ref = "ref", ref
		}
		return nil
	}
	var object struct {
		Enum   []string
		Array  *shape
		Map    *shape
		Fields map[string]*shape
		Union  []*shape
	}
	if err := json.Unmarshal(body, &object); err != nil {
		return err
	}
	switch {
	case object.Enum != nil:
		s.kind, s.values = "enum", object.Enum
	case object.Array != nil:
		s.kind, s.inner = "array", object.Array
	case object.Map != nil:
		s.kind, s.inner = "map", object.Map
	case object.Union != nil:
		s.kind, s.parts = "union", object.Union
	default:
		s.kind, s.fields = "fields", map[string]field{}
		for name, value := range object.Fields {
			key, optional := strings.CutSuffix(name, "?")
			s.fields[key] = field{value, optional}
		}
	}
	return nil
}

type request struct {
	Params [][2]json.RawMessage
	Result *shape
	params []field
}

type schema struct {
	Requests map[string]*request
	Events   map[string]*shape
	Types    map[string]*shape
	// seen 和 unseen 记录每个 Go 结构的字段有没有在接口里出现过。
	seen   map[string]bool
	unseen map[string]string
}

func readSchema(t *testing.T) *schema {
	body, err := os.ReadFile("testdata/protocol.json")
	if err != nil {
		t.Fatal(err)
	}
	s := schema{seen: map[string]bool{}, unseen: map[string]string{}}
	if err := json.Unmarshal(body, &s); err != nil {
		t.Fatal(err)
	}
	for _, r := range s.Requests {
		for _, param := range r.Params {
			var name string
			value := new(shape)
			if err := errors.Join(json.Unmarshal(param[0], &name), json.Unmarshal(param[1], value)); err != nil {
				t.Fatal(err)
			}
			r.params = append(r.params, field{value, strings.HasSuffix(name, "?")})
		}
	}
	return &s
}

// variants 展开引用和联合类型，null 只表示可以为空，不算一种。
func (s *schema) variants(at *shape) (out []*shape, null bool) {
	switch at.kind {
	case "ref":
		return s.variants(s.Types[at.ref])
	case "null":
		return nil, true
	case "union":
		for _, part := range at.parts {
			more, empty := s.variants(part)
			out, null = append(out, more...), null || empty
		}
		return out, null
	}
	return []*shape{at}, false
}

type direction bool

const (
	reading direction = false // 接口返回，由 Go 解码
	writing direction = true  // Go 写出，由接口校验
)

func customJSON(t types.Type, way direction) bool {
	name := "UnmarshalJSON"
	if way == writing {
		name = "MarshalJSON"
	}
	method, _, _ := types.LookupFieldOrMethod(types.NewPointer(t), true, nil, name)
	return method != nil
}

// jsonFields 按 encoding/json 的规则列出字段，内嵌结构的字段算在外层。
func jsonFields(s *types.Struct) map[string]types.Type {
	out := map[string]types.Type{}
	for i := range s.NumFields() {
		v := s.Field(i)
		name, _, _ := strings.Cut(reflect.StructTag(s.Tag(i)).Get("json"), ",")
		if inner, ok := v.Type().Underlying().(*types.Struct); ok && v.Embedded() && name == "" {
			for key, value := range jsonFields(inner) {
				if _, own := out[key]; !own {
					out[key] = value
				}
			}
			continue
		}
		if !v.Exported() || name == "-" {
			continue
		}
		if name == "" {
			name = v.Name()
		}
		out[name] = v.Type()
	}
	return out
}

// check 核对一个 Go 类型能不能读出或写成接口里的类型，path 用来说明是哪个字段。
func (s *schema) check(t types.Type, at *shape, way direction, path string) error {
	if customJSON(t, way) {
		return nil
	}
	if pointer, ok := t.Underlying().(*types.Pointer); ok {
		return s.check(pointer.Elem(), at, way, path)
	}
	if _, ok := t.Underlying().(*types.Interface); ok {
		return nil
	}
	variants, _ := s.variants(at)
	if slices.ContainsFunc(variants, func(v *shape) bool { return v.kind == "unknown" }) {
		return nil
	}
	mismatch := func(v *shape) error { return fmt.Errorf("%s 在接口里是 %s，Go 里是 %s", path, v.kind, t) }
	if object, ok := t.Underlying().(*types.Struct); ok {
		return s.checkStruct(t, object, variants, way, path, mismatch)
	}
	// 写出时符合其中一种即可，读取时每一种都要能解码。
	var problems []error
	for _, v := range variants {
		if err := s.checkPlain(t, v, way, path, mismatch); err != nil {
			problems = append(problems, err)
		}
	}
	if way == writing && len(problems) < len(variants) {
		return nil
	}
	return errors.Join(problems...)
}

func (s *schema) checkStruct(t types.Type, object *types.Struct, variants []*shape, way direction, path string, mismatch func(*shape) error) error {
	own := jsonFields(object)
	known := map[string]bool{}
	for _, v := range variants {
		if v.kind == "void" && len(own) == 0 {
			continue
		}
		if v.kind != "fields" && v.kind != "map" {
			return mismatch(v)
		}
		for name, value := range own {
			if v.kind == "map" {
				known[name] = true
				if err := s.check(value, v.inner, way, path+"."+name); err != nil {
					return err
				}
				continue
			}
			for key, item := range v.fields {
				// 解码时不区分大小写，写出时必须一致。
				if key != name && (way == writing || !strings.EqualFold(key, name)) {
					continue
				}
				known[name] = true
				if err := s.check(value, item.shape, way, path+"."+key); err != nil {
					return err
				}
			}
		}
		if way == writing && len(variants) == 1 {
			for key, item := range v.fields {
				if _, ok := own[key]; !ok && !item.optional {
					return fmt.Errorf("%s 缺少 %s", path, key)
				}
			}
		}
	}
	for name := range own {
		// 同一个结构会用来读几种相近的结果，读取时只要求每个字段在其中一处出现。
		id := types.TypeString(t, nil) + "." + name
		switch {
		case known[name]:
			s.seen[id] = true
		case way == writing:
			return fmt.Errorf("接口的 %s 没有字段 %s", path, name)
		default:
			s.unseen[id] = path
		}
	}
	return nil
}

func (s *schema) checkPlain(t types.Type, v *shape, way direction, path string, mismatch func(*shape) error) error {
	switch t := t.Underlying().(type) {
	case *types.Basic:
		info := t.Info()
		if (v.kind == "string" || v.kind == "enum") && info&types.IsString != 0 || v.kind == "boolean" && info&types.IsBoolean != 0 || v.kind == "number" && info&types.IsNumeric != 0 {
			return nil
		}
	case *types.Slice:
		// Go 的字节切片在 JSON 里是 base64 字符串。
		if basic, ok := t.Elem().Underlying().(*types.Basic); ok && basic.Kind() == types.Byte && v.kind == "string" {
			return nil
		}
		if v.kind == "array" {
			return s.check(t.Elem(), v.inner, way, path+"[]")
		}
	case *types.Map:
		if v.kind == "map" {
			return s.check(t.Elem(), v.inner, way, path+"{}")
		}
		if v.kind == "fields" {
			for key, item := range v.fields {
				if err := s.check(t.Elem(), item.shape, way, path+"."+key); err != nil {
					return err
				}
			}
			return nil
		}
	}
	return mismatch(v)
}

// checkValue 核对一个实参。字面量连内容一起看，其余只看静态类型。
func (s *schema) checkValue(info *types.Info, value ast.Expr, at field, path string) error {
	known := info.Types[value]
	variants, null := s.variants(at.shape)
	if known.IsNil() {
		if !at.optional && !null {
			return fmt.Errorf("%s 不能省略", path)
		}
		return nil
	}
	if literal, ok := ast.Unparen(value).(*ast.CompositeLit); ok && len(variants) == 1 {
		_, isMap := known.Type.Underlying().(*types.Map)
		if isMap && variants[0].kind == "fields" {
			return s.checkLiteral(info, literal, variants[0], path)
		}
	}
	if known.Value != nil && known.Value.Kind() == constant.String && len(variants) > 0 {
		text := constant.StringVal(known.Value)
		if !slices.ContainsFunc(variants, func(v *shape) bool { return v.kind != "enum" || slices.Contains(v.values, text) }) {
			return fmt.Errorf("%s 不接受 %q", path, text)
		}
	}
	return s.check(known.Type, at.shape, writing, path)
}

func (s *schema) checkLiteral(info *types.Info, literal *ast.CompositeLit, at *shape, path string) error {
	given := map[string]bool{}
	for _, element := range literal.Elts {
		pair := element.(*ast.KeyValueExpr)
		key := info.Types[pair.Key].Value
		if key == nil {
			return nil
		}
		name := constant.StringVal(key)
		item, ok := at.fields[name]
		if !ok {
			return fmt.Errorf("接口的 %s 没有字段 %s", path, name)
		}
		given[name] = true
		if err := s.checkValue(info, pair.Value, item, path+"."+name); err != nil {
			return err
		}
	}
	for name, item := range at.fields {
		if !item.optional && !given[name] {
			return fmt.Errorf("%s 缺少 %s", path, name)
		}
	}
	return nil
}

func (s *schema) checkArguments(info *types.Info, method string, args []ast.Expr, spread bool) error {
	r := s.Requests[method]
	if spread {
		return nil
	}
	if len(args) > len(r.params) {
		return fmt.Errorf("%s 最多 %d 个参数，传了 %d 个", method, len(r.params), len(args))
	}
	for i, param := range r.params {
		path := fmt.Sprintf("%s 的第 %d 个参数", method, i+1)
		if i >= len(args) {
			if !param.optional {
				return fmt.Errorf("%s 没有传", path)
			}
			continue
		}
		if err := s.checkValue(info, args[i], param, path); err != nil {
			return err
		}
	}
	return nil
}

type source struct {
	path  string
	files []*ast.File
	info  *types.Info
}

// loadSources 解析界面的全部包。依赖的类型从 go list 编译出的导出数据读取，不需要额外的模块。
func loadSources(t *testing.T, set *token.FileSet) []source {
	command := exec.Command("go", "list", "-export", "-deps", "-json=ImportPath,Dir,Export,GoFiles", "../...")
	command.Stderr = os.Stderr
	body, err := command.Output()
	if err != nil {
		t.Fatal(err)
	}
	type listed struct {
		ImportPath, Dir, Export string
		GoFiles                 []string
	}
	exports := map[string]string{}
	var own []listed
	for decoder := json.NewDecoder(strings.NewReader(string(body))); ; {
		var item listed
		if err := decoder.Decode(&item); err == io.EOF {
			break
		} else if err != nil {
			t.Fatal(err)
		}
		exports[item.ImportPath] = item.Export
		if strings.Contains(item.ImportPath, "/native/mygo-desktop/internal/") {
			own = append(own, item)
		}
	}
	config := types.Config{
		Importer:    importer.ForCompiler(set, "gc", func(path string) (io.ReadCloser, error) { return os.Open(exports[path]) }),
		FakeImportC: true,
		// 用到 cgo 的文件不在 GoFiles 里，其中的名字查不到，不影响这里关心的调用。
		Error: func(error) {},
	}
	var out []source
	for _, item := range own {
		var files []*ast.File
		for _, name := range item.GoFiles {
			file, err := parser.ParseFile(set, filepath.Join(item.Dir, name), nil, parser.SkipObjectResolution)
			if err != nil {
				t.Fatal(err)
			}
			files = append(files, file)
		}
		info := &types.Info{Types: map[ast.Expr]types.TypeAndValue{}, Uses: map[*ast.Ident]types.Object{}, Defs: map[*ast.Ident]types.Object{}, Instances: map[*ast.Ident]types.Instance{}}
		_, _ = config.Check(item.ImportPath, set, files, info)
		out = append(out, source{item.ImportPath, files, info})
	}
	return out
}

// callee 找出被调用的名字，泛型调用去掉类型参数。
func callee(call *ast.CallExpr) *ast.Ident {
	fun := ast.Unparen(call.Fun)
	if index, ok := fun.(*ast.IndexExpr); ok {
		fun = index.X
	}
	switch fun := fun.(type) {
	case *ast.Ident:
		return fun
	case *ast.SelectorExpr:
		return fun.Sel
	}
	return nil
}

func isClient(object types.Object) bool {
	method, ok := object.(*types.Func)
	if !ok || method.Signature().Recv() == nil {
		return false
	}
	return strings.HasSuffix(types.TypeString(method.Signature().Recv().Type(), nil), "/desk.Client")
}

// TestCallsMatchProtocol 核对每一处 Invoke、Run 和 On：名字存在，参数个数和类型相符，结果的每个字段都在接口里。
//
// 有些函数替调用方转交请求。约定转交的名字叫 method，原样转交的其余参数叫 args，这里据此核对它们的调用方；
// 另外补了参数的用别的名字，例如 extra。
func TestCallsMatchProtocol(t *testing.T) {
	protocol := readSchema(t)
	set := token.NewFileSet()
	calls := 0
	for _, src := range loadSources(t, set) {
		fail := func(node ast.Node, err error) {
			if err != nil {
				t.Errorf("%s: %v", set.Position(node.Pos()), err)
			}
		}
		text := func(value ast.Expr) (string, bool) {
			known := src.info.Types[value].Value
			if known == nil || known.Kind() != constant.String {
				return "", false
			}
			return constant.StringVal(known), true
		}
		// forwarded 记录每个 method 变量可能的取值，用变量的声明位置区分。
		forwarded := map[token.Pos][]string{}
		note := func(node ast.Node, at token.Pos, name string) bool {
			if protocol.Requests[name] == nil {
				fail(node, fmt.Errorf("没有名为 %s 的桌面接口", name))
				return false
			}
			forwarded[at] = append(forwarded[at], name)
			return true
		}
		emitted := map[string]bool{}
		each := func(visit func(ast.Node)) {
			for _, file := range src.files {
				ast.Inspect(file, func(node ast.Node) bool { visit(node); return true })
			}
		}
		result := func(name *ast.Ident) types.Type {
			if instance, ok := src.info.Instances[name]; ok && instance.TypeArgs.Len() == 1 {
				return instance.TypeArgs.At(0)
			}
			return nil
		}
		each(func(node ast.Node) {
			switch node := node.(type) {
			case *ast.AssignStmt:
				for i, left := range node.Lhs {
					name, ok := left.(*ast.Ident)
					if !ok || name.Name != "method" || len(node.Lhs) != len(node.Rhs) {
						continue
					}
					object := src.info.Defs[name]
					if object == nil {
						object = src.info.Uses[name]
					}
					if value, ok := text(node.Rhs[i]); ok && object != nil {
						note(node, object.Pos(), value)
					}
				}
			case *ast.CallExpr:
				name := callee(node)
				if name == nil {
					return
				}
				object := src.info.Uses[name]
				if isClient(object) {
					if object.Name() == "Emit" {
						event, _ := text(node.Args[0])
						emitted[event] = true
					}
					return
				}
				signature, ok := src.info.Types[node.Fun].Type.(*types.Signature)
				if !ok {
					return
				}
				for i := range signature.Params().Len() {
					param := signature.Params().At(i)
					if param.Name() != "method" || param.Pkg() == nil || param.Pkg().Path() != src.path || i >= len(node.Args) {
						continue
					}
					value, ok := text(node.Args[i])
					if !ok || !note(node, param.Pos(), value) {
						continue
					}
					calls++
					if last := signature.Params().Len() - 1; signature.Variadic() && last == i+1 && signature.Params().At(last).Name() == "args" {
						fail(node, protocol.checkArguments(src.info, value, node.Args[i+1:], node.Ellipsis.IsValid()))
					}
					if got := result(name); got != nil {
						fail(node, protocol.check(got, protocol.Requests[value].Result, reading, value))
					}
				}
			}
		})
		if strings.HasSuffix(src.path, "/desk") {
			continue
		}
		each(func(node ast.Node) {
			call, ok := node.(*ast.CallExpr)
			if !ok {
				return
			}
			name := callee(call)
			if name == nil || !isClient(src.info.Uses[name]) {
				return
			}
			at := 1
			switch name.Name {
			case "On":
				event, ok := text(call.Args[0])
				// 界面自己发出的通知不经过接口。
				if ok && emitted[event] {
					return
				}
				calls++
				if protocol.Events[event] == nil {
					fail(call, fmt.Errorf("没有名为 %q 的推送", event))
					return
				}
				fail(call, protocol.check(result(name), protocol.Events[event], reading, event))
				return
			case "Invoke", "Run":
			default:
				return
			}
			var names []string
			if value, ok := text(call.Args[at]); ok {
				names = []string{value}
				if protocol.Requests[value] == nil {
					fail(call, fmt.Errorf("没有名为 %s 的桌面接口", value))
					return
				}
			} else if variable, ok := call.Args[at].(*ast.Ident); ok && variable.Name == "method" {
				names = forwarded[src.info.Uses[variable].Pos()]
			} else if field, ok := call.Args[at].(*ast.SelectorExpr); !ok || field.Sel.Name != "method" {
				fail(call, errors.New("接口名要写成字符串常量，或来自名为 method 的变量"))
			}
			for _, value := range names {
				calls++
				fail(call, protocol.checkArguments(src.info, value, call.Args[at+1:], call.Ellipsis.IsValid()))
				got := result(name)
				if _, generic := got.(*types.TypeParam); got != nil && !generic {
					fail(call, protocol.check(got, protocol.Requests[value].Result, reading, value))
				}
			}
		})
	}
	for id, path := range protocol.unseen {
		if !protocol.seen[id] {
			t.Errorf("Go 的字段 %s 在接口里不存在，用在 %s", id, path)
		}
	}
	// 查不到调用说明这个测试本身失效了。
	if calls < 200 {
		t.Fatalf("只找到 %d 处调用", calls)
	}
}
