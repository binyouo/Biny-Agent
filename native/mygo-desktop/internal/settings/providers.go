package settings

import (
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
)

// providerGroup 是一个已保存的连接和它的模型。
type providerGroup struct {
	alias, kind, name string
	enabled           bool
	models            []any
	connection        any
}

// providerEntry 是服务商列表里的一行：目录里的接入方式，或不在目录里的自定义连接。
type providerEntry struct {
	key, iconID string
	item        desk.CatalogItem
	group       *providerGroup
}

func (e providerEntry) custom() bool { return e.item.ID == "custom" || e.item.BaseURL == "" }

// alias 是这一行对应的连接别名，还没有连接时是启用后将使用的别名。
func (e providerEntry) alias() string {
	if e.group != nil {
		return e.group.alias
	}
	return e.item.Alias
}

func (e providerEntry) connection() any {
	if e.group == nil {
		return nil
	}
	return e.group.connection
}

func (e providerEntry) protocol() string {
	return cmp.Or(str(e.connection(), "protocol"), e.item.Protocol)
}

func (e providerEntry) baseURL() string {
	return cmp.Or(str(e.connection(), "baseUrl"), e.item.BaseURL)
}

func (e providerEntry) oauth() bool { return str(e.connection(), "authMode") == "oauth-bearer" }

// health 是连接的异常状态，正常时文字为空。
type health struct{ label, tone string }

func healthOf(connection any) health {
	switch expires := num(connection, "oauthExpiresAt"); {
	case connection == nil:
	case str(connection, "authMode") == "oauth-bearer":
		if !yes(connection, "hasCredential") {
			return health{"需要登录", "error"}
		}
		if expires != 0 && int64(expires) <= time.Now().UnixMilli() {
			return health{"登录已过期", "warn"}
		}
	case yes(connection, "requiresApiKey") && !yes(connection, "hasCredential"):
		return health{"缺少密钥", "error"}
	}
	return health{}
}

func expiryHint(expires float64) string {
	if expires == 0 {
		return "已通过官方 OAuth 登录，使用订阅配额。"
	}
	switch minutes := int((time.Until(time.UnixMilli(int64(expires))) + 30*time.Second) / time.Minute); {
	case minutes <= 0:
		return "访问令牌已过期，将在下次发送时自动刷新。"
	case minutes < 60:
		return fmt.Sprintf("已登录，访问令牌 %d 分钟后自动刷新。", minutes)
	default:
		return fmt.Sprintf("已登录，访问令牌 %d 小时后自动刷新。", (minutes+30)/60)
	}
}

// providerEntries 把连接和目录合成一份列表：已启用的在前，自定义连接排在同类最后。
func providerEntries(models, connections []any) []providerEntry {
	var groups []*providerGroup
	known := map[string]*providerGroup{}
	for _, connection := range connections {
		group := &providerGroup{alias: str(connection, "providerAlias"), kind: str(connection, "providerType"), name: str(connection, "displayName"), enabled: at(connection, "enabled") != false, connection: connection}
		known[group.alias] = group
		groups = append(groups, group)
	}
	for _, model := range models {
		alias := str(model, "provider")
		group := known[alias]
		if group == nil {
			group = &providerGroup{alias: alias, kind: str(model, "providerType"), enabled: true}
			known[alias] = group
			groups = append(groups, group)
		}
		group.models = append(group.models, model)
	}
	taken, rest := map[string]*providerGroup{}, []*providerGroup(nil)
	for _, group := range groups {
		if item := desk.CatalogFor(group.alias, group.kind, str(group.connection, "baseUrl")); item != nil {
			taken[item.ID] = group
		} else {
			rest = append(rest, group)
		}
	}
	var entries []providerEntry
	for _, item := range desk.ProviderCatalog() {
		group := taken[item.ID]
		if item.ID == "openai-compatible" && group == nil {
			continue
		}
		entry := providerEntry{key: item.ID, item: item, iconID: item.IconID, group: group}
		if group != nil {
			entry.key = "provider:" + group.alias
			entry.iconID = desk.ProviderInfo{Catalog: &item}.IconFor(str(group.connection, "icon"))
		}
		entries = append(entries, entry)
	}
	for _, group := range rest {
		address, badge, mode := str(group.connection, "baseUrl"), "自定义", "api"
		if group.kind == "acp" {
			badge, mode = "ACP", "acp"
		}
		label := cmp.Or(group.name, hostOf(address), group.alias)
		entries = append(entries, providerEntry{
			key: "provider:" + group.alias, group: group, iconID: desk.NamedIcon(str(group.connection, "icon"), cmp.Or(group.name, group.alias)),
			item: desk.CatalogItem{ID: "custom", Type: group.kind, Label: label, Description: cmp.Or(address, group.kind), Badge: badge, Mode: mode, BaseURL: address, RequiresAPIKey: true, IconTone: "compatible"},
		})
	}
	rank := func(e providerEntry) int {
		order := 4
		if e.group != nil && e.group.enabled {
			order = 0
		} else if e.group != nil {
			order = 2
		}
		if e.item.ID == "custom" {
			order++
		}
		return order
	}
	slices.SortStableFunc(entries, func(a, b providerEntry) int { return rank(a) - rank(b) })
	return entries
}

func hostOf(address string) string {
	if parsed, err := url.Parse(address); err == nil {
		return parsed.Hostname()
	}
	return ""
}

var notAlias = regexp.MustCompile(`(?i)[^a-z0-9.-]+`)

func modelAlias(provider, model string) string {
	low, name := strings.ToLower(provider), strings.ToLower(model)
	if name != low && !strings.HasPrefix(name, low+"-") {
		model = provider + "-" + model
	}
	return notAlias.ReplaceAllString(model, "-")
}

var notSlug = regexp.MustCompile(`[^a-z0-9]+`)

func slug(text string) string {
	return strings.Trim(notSlug.ReplaceAllString(strings.ToLower(strings.TrimSpace(text)), "-"), "-")
}

// freeAlias 为自定义连接取一个没有被占用的别名。
func freeAlias(name, address string, connections []any) string {
	base := cmp.Or(slug(name), slug(hostOf(address)), slug(address), "provider")
	used := map[string]bool{}
	for _, connection := range connections {
		used[str(connection, "providerAlias")] = true
	}
	for _, item := range desk.ProviderCatalog() {
		used[item.Alias] = true
	}
	alias := base
	for i := 2; used[alias]; i++ {
		alias = base + "-" + strconv.Itoa(i)
	}
	return alias
}

func apiFormat(id string) desk.APIFormat {
	formats := desk.APIFormats()
	return formats[max(slices.IndexFunc(formats, func(f desk.APIFormat) bool { return f.ID == id }), 0)]
}

func formatOf(protocol, backend string) string {
	switch {
	case backend == "responses" || backend == "google_generative_ai":
		return backend
	case backend == "anthropic_messages" || protocol == "anthropic":
		return "anthropic_messages"
	}
	return "chat_completions"
}

// recommendedFormat 是没有指定格式时这类连接实际使用的格式。
func recommendedFormat(kind, protocol string) string {
	if protocol == "" {
		for _, item := range desk.ProviderCatalog() {
			if item.Type == kind && item.APIFormat != "" {
				return item.APIFormat
			}
		}
	}
	return formatOf(protocol, "")
}

func (e providerEntry) formats() []option {
	ids := []string{"chat_completions"}
	switch kind := e.item.Type; {
	case kind == "anthropic" || kind == "claude-subscription":
		ids = []string{"anthropic_messages"}
	case kind == "openai-codex":
		ids = []string{"responses"}
	case kind == "gemini":
		ids = append(ids, "google_generative_ai")
	case e.item.ID == "custom" || kind == "openai-compatible" && e.baseURL() == "":
		ids = nil
		for _, format := range desk.APIFormats() {
			ids = append(ids, format.ID)
		}
	case e.protocol() == "anthropic":
		ids = []string{"anthropic_messages", "chat_completions", "responses"}
	case kind == "openai" || kind == "openai-compatible":
		ids = append(ids, "responses")
	}
	var options []option
	for _, id := range ids {
		options = append(options, option{id, apiFormat(id).Label})
	}
	return options
}

// given 去掉没有值的字段，发送时表示省略。
func given(values doc) doc {
	for key, value := range values {
		if value == nil || value == "" {
			delete(values, key)
		}
	}
	return values
}

// first 取第一个有值的内容。
func first(values ...any) any {
	for _, value := range values {
		if value != nil {
			return value
		}
	}
	return nil
}

// connectionInput 是一个连接在模型配置里共同的字段。
func (e providerEntry) connectionInput() doc {
	return doc{"providerAlias": e.alias(), "providerType": e.item.Type, "protocol": e.protocol(), "baseUrl": e.baseURL()}
}

// choiceInput 是已配置模型的完整配置，extra 覆盖其中的字段。
func (e providerEntry) choiceInput(model any) doc {
	input, traits := e.connectionInput(), fields(model, "capabilities")
	for key, value := range (doc{
		"alias": str(model, "alias"), "displayName": str(model, "displayName"), "model": str(model, "model"), "supportsTools": at(model, "supportsTools") != false, "supportsThinking": len(list(model, "efforts")) > 0,
		"parallelToolCalls": traits["parallelToolCalls"], "reasoningStream": traits["reasoningStream"], "reasoningSummary": traits["reasoningSummary"], "supportsVision": traits["vision"], "supportsAudio": traits["audio"],
		"thinkingLevelMap": at(model, "thinkingLevelMap"), "apiBackend": at(model, "apiBackend"),
	}) {
		input[key] = value
	}
	return given(input)
}

// catalogInput 是把目录里的模型加入连接时的配置。
func (e providerEntry) catalogInput(model doc) doc {
	input := e.connectionInput()
	for _, key := range []string{"parallelToolCalls", "reasoningStream", "reasoningSummary", "supportsVision", "supportsAudio", "thinkingLevelMap", "apiBackend"} {
		input[key] = model[key]
	}
	id := str(model, "id")
	input["alias"], input["displayName"], input["model"] = modelAlias(e.alias(), id), str(model, "displayName"), id
	input["supportsTools"], input["supportsThinking"], input["requiresApiKey"] = true, yes(model, "supportsThinking"), e.item.RequiresAPIKey
	return given(input)
}

// fetchedModel 把接口返回的模型转成目录的格式。
func fetchedModel(entry any) doc {
	traits := fields(entry, "capabilities")
	return given(doc{
		"id": str(entry, "id"), "displayName": str(entry, "displayName"), "supportsThinking": len(list(entry, "reasoningEfforts")) > 0 || yes(traits, "reasoning"),
		"parallelToolCalls": traits["parallelToolCalls"], "reasoningStream": traits["reasoningStream"], "reasoningSummary": traits["reasoningSummary"], "supportsVision": traits["vision"], "supportsAudio": traits["audio"],
		"contextWindow": at(entry, "contextWindow"), "contextWindowIsFallback": at(entry, "contextWindow") == nil, "maxOutputTokens": at(entry, "maxOutputTokens"), "thinkingLevelMap": at(entry, "thinkingLevelMap"), "apiBackend": at(entry, "apiBackend"),
	})
}

// mergeModels 合并可获取的模型和已配置的模型，已配置的以用户设置为准。只在配置里出现的标为手动添加。
func mergeModels(available []doc, configured []any) []doc {
	byID := map[string]any{}
	for _, model := range configured {
		byID[str(model, "model")] = model
	}
	project := func(model any, live doc) doc {
		traits := fields(model, "capabilities")
		next := given(doc{
			"id": str(model, "model"), "displayName": first(live["displayName"], at(model, "displayName")), "supportsThinking": len(list(model, "efforts")) > 0 || yes(live, "supportsThinking"),
			"supportsTools": first(at(model, "supportsTools"), live["supportsTools"], true), "parallelToolCalls": first(traits["parallelToolCalls"], live["parallelToolCalls"]),
			"reasoningStream": first(traits["reasoningStream"], live["reasoningStream"]), "reasoningSummary": first(traits["reasoningSummary"], live["reasoningSummary"]),
			"supportsVision": first(traits["vision"], live["supportsVision"]), "supportsAudio": first(traits["audio"], live["supportsAudio"]),
			"contextWindow": first(at(model, "contextWindow"), live["contextWindow"]), "contextWindowIsFallback": first(at(model, "contextWindowIsFallback"), live["contextWindowIsFallback"]),
			"maxOutputTokens": first(at(model, "maxOutputTokens"), live["maxOutputTokens"]), "thinkingLevelMap": first(at(model, "thinkingLevelMap"), live["thinkingLevelMap"]), "apiBackend": first(at(model, "apiBackend"), live["apiBackend"]),
		})
		if yes(model, "contextWindowIsFallback") && live["contextWindow"] != nil {
			next["contextWindow"], next["contextWindowIsFallback"] = live["contextWindow"], yes(live, "contextWindowIsFallback")
		}
		return next
	}
	var merged []doc
	seen := map[string]bool{}
	for _, model := range available {
		id := str(model, "id")
		if seen[id] {
			continue
		}
		seen[id] = true
		if choice := byID[id]; choice != nil {
			model = project(choice, model)
		}
		merged = append(merged, model)
	}
	for _, model := range configured {
		if id := str(model, "model"); !seen[id] {
			seen[id] = true
			next := project(model, doc{})
			next["isManual"] = true
			merged = append(merged, next)
		}
	}
	return merged
}

var secrets = []struct {
	pattern *regexp.Regexp
	with    string
}{
	{regexp.MustCompile(`^(?:Error:\s*)+`), ""}, {regexp.MustCompile(`(?i)Bearer\s+[^\s,;"']+`), "Bearer [已隐藏]"}, {regexp.MustCompile(`(?i)\bsk-[a-z0-9_-]+`), "[已隐藏]"},
	{regexp.MustCompile(`(?i)([?&](?:api[_-]?key|token|key)=)[^&\s]+`), "$1[已隐藏]"},
}

// cleaned 去掉服务商错误里可能带出的密钥。
func cleaned(message string) string {
	for _, secret := range secrets {
		message = secret.pattern.ReplaceAllString(message, secret.with)
	}
	return cmp.Or(strings.TrimSpace(message), "请求失败，请检查服务地址和连接设置后重试。")
}

// providers 是模型供应商页面的状态。
type providers struct {
	c       *Center
	entries *ui.Memo[[]providerEntry]
	active  *ui.Signal[string]
	query   *ui.Signal[string]
	// notices 按服务商保存操作结果，切换后仍保留在各自的页面。
	notices *ui.Signal[map[string]string]
	// saving 期间禁止会改动模型列表的操作。
	saving *ui.Signal[bool]
	// live、fetching、failed 是各连接重新获取的模型列表。
	live     *ui.Signal[map[string]liveModels]
	fetching *ui.Signal[map[string]bool]
	failed   *ui.Signal[map[string]string]
	fetches  map[string]int
	tests    *ui.Signal[testState]
	testSeq  int
	login    *modelLogin
	editor   *connectionEditor
	creating *ui.Signal[bool]
	options  *ui.Signal[string]
}

type liveModels struct {
	models []doc
	from   string
}

// testState 是当前服务商最近一次连接测试。
type testState struct {
	alias, model string
	running      bool
	result       doc
}

func with[V any](state *ui.Signal[map[string]V], key string, value V) {
	next := map[string]V{key: value}
	for name, current := range state.Peek() {
		if name != key {
			next[name] = current
		}
	}
	state.Set(next)
}

func (c *Center) newProviders() *providers {
	p := &providers{
		c: c, active: ui.NewSignal(""), query: ui.NewSignal(""), notices: ui.NewSignalFunc(map[string]string{}, nil), saving: ui.NewSignal(false),
		live: ui.NewSignalFunc(map[string]liveModels{}, nil), fetching: ui.NewSignalFunc(map[string]bool{}, nil), failed: ui.NewSignalFunc(map[string]string{}, nil), fetches: map[string]int{},
		tests: ui.NewSignalFunc(testState{}, nil), creating: ui.NewSignal(false), options: ui.NewSignal(""),
	}
	p.entries = ui.NewMemoFunc(func() []providerEntry {
		return providerEntries(list(c.draft.saved("models", "configured")), c.connections())
	}, nil)
	p.login = newModelLogin(p)
	ui.OnCleanup(c.draft.register(func(done func(bool)) { p.flush(done) }))
	ui.OnCleanup(func() {
		p.login.reset(true)
		for alias := range p.fetches {
			p.fetches[alias]++
		}
		p.testSeq++
	})
	// 连接变化后，之前的测试结果不再可信。
	ui.Watch(func() string {
		e := p.current()
		return fmt.Sprint(e.alias(), "\n", str(e.connection(), "baseUrl"), "\n", str(e.connection(), "apiBackend"), "\n", e.group != nil && e.group.enabled)
	}, func(_, _ string) { p.resetTest() })
	return p
}

// current 是正在查看的服务商。启用后列表项换成连接，仍指向同一项；连接被删除时回到第一项。
func (p *providers) current() providerEntry {
	entries, key := p.entries.Get(), p.active.Get()
	for _, match := range []func(providerEntry) bool{func(e providerEntry) bool { return e.key == key }, func(e providerEntry) bool { return e.item.ID == key }} {
		if i := slices.IndexFunc(entries, match); i >= 0 {
			return entries[i]
		}
	}
	if len(entries) == 0 {
		return providerEntry{}
	}
	return entries[0]
}

func (p *providers) peek() providerEntry { return ui.Untrack(p.current) }

func (p *providers) notify(key, message string) { with(p.notices, key, cleaned(message)) }

func (p *providers) fail(key string, err error) {
	if err != nil {
		p.notify(key, err.Error())
	}
}

func (p *providers) flush(done func(bool)) {
	if p.editor == nil {
		done(true)
		return
	}
	p.editor.flush(done)
}

// selectEntry 切换服务商，先写完正在编辑的地址和密钥。
func (p *providers) selectEntry(key string) {
	if key == p.peek().key {
		return
	}
	p.flush(func(ok bool) {
		if ok {
			p.active.Set(key)
		}
	})
}

// write 保存一次模型配置，期间锁定列表。done 只在写入成功后执行。
func (p *providers) write(update func(snapshot doc) doc, done func()) {
	if p.saving.Peek() {
		return
	}
	key := p.peek().key
	p.saving.Set(true)
	p.c.draft.saveModels(func(snapshot doc) doc {
		models := update(snapshot)
		for _, name := range []string{"upserts", "removeAliases"} {
			if models[name] == nil {
				models[name] = []any{}
			}
		}
		return models
	}, func(result doc, err error) {
		p.saving.Set(false)
		p.fail(key, err)
		if str(result, "status") == "committed" && done != nil {
			done()
		}
	})
}

// patch 修改连接自身的字段。结果为空时表示没有写入。
func (p *providers) patch(fields doc, done func(committed bool, err error)) {
	p.c.draft.saveModels(func(doc) doc {
		return doc{"upserts": []any{}, "removeAliases": []any{}, "customProviders": []any{fields}}
	}, func(result doc, err error) {
		done(err == nil && str(result, "status") == "committed", err)
	})
}

// models 是当前服务商可以启用的全部模型。
func (p *providers) models() []doc {
	e := p.current()
	if e.group == nil {
		return nil
	}
	live, saved := p.live.Get()[e.group.alias], []doc(nil)
	if live.from == sourceOf(e.group.connection) {
		saved = live.models
	}
	if saved == nil {
		for _, entry := range list(p.c.draft.saved("models", "catalogs"), e.group.alias) {
			saved = append(saved, fetchedModel(entry))
		}
	}
	if len(saved) == 0 {
		for _, model := range e.item.Models {
			saved = append(saved, as[doc](model))
		}
	}
	return mergeModels(saved, e.group.models)
}

// sourceOf 标识模型列表来自哪个地址，连接改动后旧列表作废。
func sourceOf(connection any) string {
	return strings.Join([]string{str(connection, "baseUrl"), str(connection, "protocol"), str(connection, "apiBackend")}, "\n")
}

func (p *providers) sourceNow(alias string) string {
	for _, connection := range ui.Untrack(p.c.connections) {
		if str(connection, "providerAlias") == alias {
			return sourceOf(connection)
		}
	}
	return ""
}

// refresh 重新获取模型列表，失败时保留原有列表。
func (p *providers) refresh(alias string) {
	p.fetches[alias]++
	seq, from := p.fetches[alias], p.sourceNow(alias)
	with(p.fetching, alias, true)
	with(p.failed, alias, "")
	p.c.Client.Invoke(func(result doc, err error) {
		if seq != p.fetches[alias] {
			return
		}
		with(p.fetching, alias, false)
		if from != p.sourceNow(alias) {
			return
		}
		if err != nil {
			with(p.failed, alias, cleaned(err.Error()))
			return
		}
		models := []doc{}
		for _, entry := range list(result, "models") {
			models = append(models, fetchedModel(entry))
		}
		with(p.live, alias, liveModels{models: models, from: from})
	}, "fetchModelCatalog", p.c.draft.project, alias, true)
}

func (p *providers) resetTest() {
	p.testSeq++
	p.tests.Set(testState{})
}

// test 用一个模型发起真实请求。
func (p *providers) test(model any) {
	e := p.peek()
	if e.group == nil || !e.group.enabled {
		return
	}
	p.testSeq++
	seq, state := p.testSeq, testState{alias: e.group.alias, model: str(model, "alias"), running: true}
	p.tests.Set(state)
	p.c.Client.Invoke(func(result doc, err error) {
		if seq != p.testSeq {
			return
		}
		if err != nil {
			result = doc{"ok": false, "message": cleaned(err.Error())}
		}
		state.running, state.result = false, result
		p.tests.Set(state)
	}, "testModelConfiguration", p.c.draft.project, e.choiceInput(model))
}

// toggle 启用或停用一组模型。停用只是不再出现在选择列表，配置仍然保留。
func (p *providers) toggle(models []doc, on bool) {
	e := p.peek()
	if e.group == nil || len(models) == 0 {
		return
	}
	upserts := []any{}
	if on {
		for _, model := range models {
			if !slices.ContainsFunc(e.group.models, func(item any) bool { return str(item, "model") == str(model, "id") }) {
				upserts = append(upserts, e.catalogInput(model))
			}
		}
	}
	p.write(func(snapshot doc) doc {
		profiles := fields(snapshot, "models", "modelProfiles", e.group.alias)
		for _, model := range models {
			profiles = put(profiles, on, str(model, "id"), "showInPicker")
		}
		return doc{"upserts": upserts, "modelProfiles": doc{e.group.alias: profiles}}
	}, nil)
}

// enable 用目录里的首个模型建立连接。
func (p *providers) enable(e providerEntry) {
	if len(e.item.Models) == 0 {
		return
	}
	input := e.catalogInput(as[doc](e.item.Models[0]))
	input["makeDefault"] = str(ui.Untrack(func() any { return p.c.draft.saved("models") }), "defaultModel") == ""
	p.write(func(doc) doc { return doc{"upserts": []any{input}} }, func() { p.refresh(e.item.Alias) })
}

// addManual 按模型 ID 手动添加一个模型。
func (p *providers) addManual(id, name string, done func(added bool)) {
	e := p.peek()
	id = strings.TrimSpace(id)
	if slices.ContainsFunc(e.group.models, func(item any) bool { return str(item, "model") == id }) {
		p.notify(e.key, "该模型已配置，请在模型列表中选择。")
		done(false)
		return
	}
	input := e.catalogInput(doc{"id": id, "displayName": cmp.Or(strings.TrimSpace(name), id)})
	delete(input, "supportsThinking")
	p.write(func(doc) doc { return doc{"upserts": []any{input}} }, func() {
		p.notify(e.key, "已添加 "+id)
		done(true)
	})
}

func (p *providers) removeManual(model any) {
	e, name := p.peek(), str(model, "displayName")
	p.c.ask(question{title: "确定要删除手动模型「" + name + "」吗？", action: "删除", yes: func() {
		p.write(func(doc) doc { return doc{"removeAliases": []any{str(model, "alias")}} }, func() { p.notify(e.key, "已删除 "+name) })
	}})
}

// remove 删除整个连接。最后一个有模型的连接不能删除。
func (p *providers) remove() {
	e := p.peek()
	if e.group == nil || p.saving.Peek() {
		return
	}
	total := len(list(ui.Untrack(func() any { return p.c.draft.saved("models", "configured") })))
	if len(e.group.models) > 0 && total <= len(e.group.models) {
		p.notify(e.key, "至少需要保留一个模型连接")
		return
	}
	p.c.ask(question{title: "确定要删除服务商「" + e.item.Label + "」吗？", text: "将删除此连接的模型与本地凭据引用，此操作无法撤销。", action: "删除", yes: func() {
		p.flush(func(ok bool) {
			if ok {
				p.write(func(doc) doc { return doc{"removeProviderAliases": []any{e.group.alias}} }, func() { p.login.reset(true) })
			}
		})
	}})
}

// create 建立自定义连接。密钥先暂存，写入后立即释放暂存。
func (p *providers) create(name, address, key, format, icon string, done func(error)) {
	draft := p.c.draft
	chosen, alias := apiFormat(format), freeAlias(name, address, ui.Untrack(p.c.connections))
	save := func(handle string) {
		p.patch(given(doc{"alias": alias, "displayName": name, "baseUrl": address, "icon": icon, "protocol": chosen.Protocol, "apiBackend": chosen.APIBackend, "apiKeyHandle": handle}), func(committed bool, err error) {
			if handle != "" {
				draft.releaseCredential(handle)
			}
			if err == nil && !committed {
				err = errors.New("服务商连接保存失败，请重试。")
			}
			if err == nil {
				p.active.Set("provider:" + alias)
				p.notify("provider:"+alias, "已添加自定义服务商 "+name)
			}
			done(err)
		})
	}
	if key == "" {
		save("")
		return
	}
	draft.stageCredential(key, p.scope(alias), func(staged doc, err error) {
		if err != nil {
			done(err)
			return
		}
		save(str(staged, "handle"))
	})
}

func (p *providers) scope(alias string) doc {
	return doc{"projectId": p.c.draft.project, "purpose": "model", "providerAlias": alias}
}

// connectionEditor 保存正在编辑的地址和密钥：停止输入后自动写入，离开前等待写完。
type connectionEditor struct {
	p        *providers
	alias    string
	key, url *autosave
	// keyState 为空、saving、saved 或 error。
	keyState *ui.Signal[string]
	closed   bool
}

func (p *providers) newEditor(e providerEntry) *connectionEditor {
	edit := &connectionEditor{p: p, alias: e.alias(), keyState: ui.NewSignal("")}
	edit.key = newAutosave(p.c.Client, "", edit.writeKey, edit.report)
	edit.url = newAutosave(p.c.Client, e.baseURL(), edit.writeURL, edit.report)
	ui.Watch(func() string { return p.current().baseURL() }, func(next, _ string) {
		if !edit.url.dirty {
			edit.url.text.Set(next)
		}
	})
	p.editor = edit
	ui.OnCleanup(func() {
		edit.closed = true
		edit.key.stop()
		edit.url.stop()
		edit.key.text.Set("")
		if p.editor == edit {
			p.editor = nil
			p.c.draft.pendingEdits.Set(false)
		}
	})
	return edit
}

func (e *connectionEditor) report() {
	if !e.closed {
		e.p.c.draft.pendingEdits.Set(e.key.dirty || e.url.dirty)
	}
}

func (e *connectionEditor) typedKey() {
	e.p.resetTest()
	e.keyState.Set("")
	e.key.typed(!blank(e.key.text.Peek()))
}

// leaveKey 在离开输入框时写入，已经写入的密钥不再留在界面上。
func (e *connectionEditor) leaveKey() {
	if !e.key.dirty && e.keyState.Peek() == "saved" {
		e.key.text.Set("")
	}
	e.key.commit(nil)
}

func (e *connectionEditor) writeKey(value string, done func(bool)) {
	draft := e.p.c.draft
	finish := func(ok bool, err error) {
		e.p.fail("provider:"+e.alias, err)
		if !e.closed {
			e.keyState.Set("error")
			if ok {
				e.keyState.Set("saved")
				e.p.refresh(e.alias)
			}
		}
		done(ok)
	}
	e.keyState.Set("saving")
	draft.stageCredential(value, e.p.scope(e.alias), func(staged doc, err error) {
		if err != nil {
			finish(false, err)
			return
		}
		handle := str(staged, "handle")
		e.p.patch(doc{"alias": e.alias, "apiKeyHandle": handle}, func(committed bool, err error) {
			draft.releaseCredential(handle)
			finish(committed, err)
		})
	})
}

func (e *connectionEditor) typedURL() {
	e.p.resetTest()
	e.url.typed(true)
	if !validURL(e.url.text.Peek()) {
		e.url.cancel()
	}
}

func (e *connectionEditor) writeURL(value string, done func(bool)) {
	entry := "provider:" + e.alias
	switch {
	case value == "" || !validURL(value):
		e.p.notify(entry, "请填写完整的服务地址。")
		done(false)
		return
	case value == e.p.peek().baseURL():
		done(true)
		return
	}
	e.p.patch(doc{"alias": e.alias, "baseUrl": value}, func(committed bool, err error) {
		e.p.fail(entry, err)
		if committed && !e.closed {
			e.p.resetTest()
			e.p.notify(entry, "服务地址已保存")
		}
		done(committed)
	})
}

// flush 写完密钥和地址。写入期间又有新输入时继续写，直到没有未保存的内容。
func (e *connectionEditor) flush(done func(bool)) {
	e.key.commit(func(ok bool) {
		if !ok {
			done(false)
			return
		}
		e.url.commit(func(ok bool) {
			if ok && (e.key.dirty || e.url.dirty) {
				e.flush(done)
			} else {
				done(ok)
			}
		})
	})
}

// modelLogin 是账号类服务商的登录流程。
type modelLogin struct {
	p *providers
	// stage 为空、opening、waiting 或 submitted。
	stage, err, code *ui.Signal[string]
	request          *ui.Signal[doc]
	provider         string
	seq              int
}

func newModelLogin(p *providers) *modelLogin {
	return &modelLogin{p: p, stage: ui.NewSignal(""), err: ui.NewSignal(""), code: ui.NewSignal(""), request: ui.NewSignalFunc[doc](nil, nil)}
}

// reset 结束登录流程，cancel 为真时通知桌面端放弃正在等待的授权。
func (l *modelLogin) reset(cancel bool) {
	l.seq++
	if request := l.request.Peek(); cancel && request != nil {
		l.p.c.Client.Invoke(func(json.RawMessage, error) {}, "cancelModelLogin", l.p.c.draft.project, l.provider, str(request, "authRequestId"))
	}
	l.request.Set(nil)
	l.provider = ""
	for _, state := range []*ui.Signal[string]{l.stage, l.err, l.code} {
		state.Set("")
	}
}

func (l *modelLogin) start(e providerEntry) {
	if e.item.LoginProvider == "" || l.stage.Peek() != "" {
		return
	}
	l.seq++
	seq, project := l.seq, l.p.c.draft.project
	l.stage.Set("opening")
	l.err.Set("")
	l.p.c.Client.Invoke(func(request doc, err error) {
		if seq != l.seq {
			if err == nil {
				l.p.c.Client.Invoke(func(json.RawMessage, error) {}, "cancelModelLogin", project, e.item.LoginProvider, str(request, "authRequestId"))
			}
			return
		}
		if err != nil {
			l.stage.Set("")
			l.err.Set(cleaned(err.Error()))
			return
		}
		l.provider = e.item.LoginProvider
		l.request.Set(request)
		if str(request, "method") == "browser-callback" {
			l.complete(e, request, "")
		} else {
			l.stage.Set("waiting")
		}
	}, "startModelLogin", project, e.item.LoginProvider)
}

func (l *modelLogin) again(e providerEntry) {
	if e.item.LoginProvider == "" {
		l.p.notify(e.key, "该连接没有可用的登录方式。")
		return
	}
	l.reset(true)
	l.start(e)
}

func (l *modelLogin) submit(e providerEntry) {
	if request := l.request.Peek(); request != nil && l.provider == e.item.LoginProvider {
		l.complete(e, request, l.code.Peek())
	}
}

// complete 用授权换取凭据，再把账号可用的模型写入配置。
func (l *modelLogin) complete(e providerEntry, request doc, code string) {
	seq, draft := l.seq, l.p.c.draft
	l.stage.Set("submitted")
	l.err.Set("")
	failed := func(err error) {
		if seq != l.seq {
			return
		}
		message := err.Error()
		retry := str(request, "method") == "paste-code" && (strings.Contains(message, "授权码格式不正确") || strings.Contains(message, "state 校验失败"))
		if retry {
			l.stage.Set("waiting")
		} else {
			l.reset(false)
		}
		l.err.Set(cleaned(message))
	}
	var pasted any
	if str(request, "method") == "paste-code" {
		pasted = code
	}
	l.p.c.Client.Invoke(func(result doc, err error) {
		if err != nil {
			failed(err)
			return
		}
		handle := str(result, "handle")
		if seq != l.seq {
			draft.releaseCredential(handle)
			return
		}
		alias, upserts := e.item.Alias, []any{}
		unset := str(ui.Untrack(func() any { return draft.saved("models") }), "defaultModel") == ""
		for i, model := range list(result, "models") {
			input := e.catalogInput(doc{"id": str(model, "id"), "displayName": str(model, "displayName"), "supportsThinking": yes(model, "supportsThinking")})
			input["alias"], input["providerAlias"], input["makeDefault"] = modelAlias(alias, str(model, "id")), alias, i == 0 && unset
			upserts = append(upserts, input)
		}
		draft.saveModels(func(doc) doc {
			return doc{"upserts": upserts, "removeAliases": []any{}, "oauthCredentialHandles": []any{handle}}
		}, func(saved doc, err error) {
			draft.releaseCredential(handle)
			if err == nil && str(saved, "status") != "committed" {
				err = errors.New(cmp.Or(str(saved, "message"), "登录配置保存失败，请重新登录。"))
			}
			if err != nil {
				failed(err)
				return
			}
			if seq == l.seq {
				l.reset(false)
				l.p.active.Set("provider:" + alias)
				l.p.notify("provider:"+alias, "连接成功 · "+e.item.Label)
			}
		})
	}, "completeModelLoginForSettings", draft.project, e.item.LoginProvider, str(request, "authRequestId"), pasted)
}
