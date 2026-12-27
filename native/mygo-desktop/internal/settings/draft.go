package settings

import (
	"encoding/json"
	"errors"
	"maps"
	"slices"
	"time"

	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
)

// saveState 是保存事务的进度。
type saveState string

const (
	clean            saveState = "clean"
	dirty            saveState = "dirty"
	invalid          saveState = "invalid"
	saving           saveState = "saving"
	recoveryRequired saveState = "recovery_required"
)

// saveTimeout 之后不再等待保存结果。适配器可能仍在后台完成，重新读取后才能知道。
const saveTimeout = 20 * time.Second

// autosaveDelay 是改动停下后等待的时间，连续输入和连点合成一次提交。
const autosaveDelay = 300 * time.Millisecond

// plainFields 是草稿里与快照同名、同结构的设置。
var plainFields = []string{"activity", "identity", "memory", "compaction", "chatParams", "subagent", "permission"}

type earlyAppearance struct{ base, draft desk.Appearance }

// draft 保存当前项目的设置快照，以及用户尚未保存的改动。
type draft struct {
	client *desk.Client
	hooks  *Hooks
	fail   func(error)

	snapshot, edits, global *ui.Signal[doc]
	early                   *ui.Signal[*earlyAppearance]
	loading                 *ui.Signal[bool]
	loadError, saveError    *ui.Signal[string]
	state                   *ui.Signal[saveState]
	// selecting 表示只是在切换工具模型等即时生效的选择。
	selecting, pendingEdits *ui.Signal[bool]

	active, wanted     bool
	project            string
	cache              map[string]doc
	generation, loaded int
	credentials        map[string]bool
	// wait 是设置窗口的计时器，没有窗口时用后台计时。pending 取消尚未到点的自动保存。
	// held 表示上次保存失败，用户再改动或点「重试」之前不再自动提交，免得反复失败。
	wait    func(time.Duration, func()) (cancel func())
	pending func()
	held    bool

	activityQueue queue
	models        queue
	modelFailures int
	modelSaves    int
	selections    int
	editors       map[int]func(func(bool))
	nextEditor    int
	reported      doc
}

// queue 让同一类写入依次执行，后一次看到前一次的结果。
type queue struct {
	jobs    []func(done func())
	running bool
	idle    []func()
}

func (q *queue) add(job func(done func())) {
	q.jobs = append(q.jobs, job)
	if !q.running {
		q.next()
	}
}

func (q *queue) next() {
	if len(q.jobs) == 0 {
		q.running = false
		waiting := q.idle
		q.idle = nil
		for _, fn := range waiting {
			fn()
		}
		return
	}
	job := q.jobs[0]
	q.jobs, q.running = q.jobs[1:], true
	job(q.next)
}

func (q *queue) whenIdle(fn func()) {
	if !q.running {
		fn()
		return
	}
	q.idle = append(q.idle, fn)
}

func newDraft(client *desk.Client, hooks *Hooks, fail func(error)) *draft {
	content := func() *ui.Signal[doc] { return ui.NewSignalFunc[doc](nil, nil) }
	return &draft{
		client: client, hooks: hooks, fail: fail,
		snapshot: content(), edits: content(), global: content(), early: ui.NewSignal[*earlyAppearance](nil),
		loading: ui.NewSignal(false), loadError: ui.NewSignal(""), saveError: ui.NewSignal(""), state: ui.NewSignal(clean),
		selecting: ui.NewSignal(false), pendingEdits: ui.NewSignal(false),
		cache: map[string]doc{}, credentials: map[string]bool{}, editors: map[int]func(func(bool)){}, loaded: -1,
	}
}

// use 切换到一个项目。未保存的改动属于原来的项目，随之丢弃。
func (d *draft) use(project string) {
	if d.project == project {
		return
	}
	d.releaseAll()
	d.cancelAutosave()
	d.held = false
	if d.early.Peek() != nil || d.dirtyCount() > 0 {
		d.client.Run(d.fail, "previewAppearance", desk.Null)
	}
	d.project = project
	d.generation++
	d.modelSaves, d.selections = 0, 0
	cached := d.cache[project]
	d.snapshot.Set(cached)
	d.edits.Set(draftOf(cached))
	d.global.Set(nil)
	d.early.Set(nil)
	d.saveError.Set("")
	d.loadError.Set("")
	d.state.Set(stateOf(cached))
	d.selecting.Set(false)
	d.pendingEdits.Set(false)
	d.loading.Set(false)
	d.sync()
}

// show 表示设置中心是否打开、当前页面是否需要快照。每次打开都会重新读取，期间先显示上一次的内容。
func (d *draft) show(active, wanted bool) {
	if d.active != active {
		d.generation++
	}
	d.active, d.wanted = active, wanted
	d.sync()
	d.report()
}

func (d *draft) sync() {
	if d.active && d.wanted && d.loaded != d.generation {
		d.load()
	}
}

func (d *draft) load() {
	generation := d.generation
	d.loaded = generation
	before := d.snapshot.Peek()
	d.loadError.Set("")
	if before == nil {
		d.global.Set(nil)
		d.saveError.Set("")
		d.loading.Set(true)
	}
	finish := func(err error) {
		d.loading.Set(false)
		if err != nil {
			d.loaded = -1
			if before == nil {
				d.loadError.Set(err.Error())
			}
		}
		d.report()
	}
	if d.project == "" {
		d.client.Invoke(func(next doc, err error) {
			if generation != d.generation {
				return
			}
			if err == nil {
				d.global.Set(next)
			}
			finish(err)
		}, "activitySettings")
		return
	}
	d.client.Invoke(func(next doc, err error) {
		if generation != d.generation {
			return
		}
		// 读取期间保存过的内容更新，旧结果不再覆盖。
		if err == nil && same(d.snapshot.Peek(), before) {
			d.adopt(next, draftOf(before))
		}
		finish(err)
	}, "settingsSnapshot", d.project)
}

// optional 把空字符串当作省略的参数。
func optional(value string) any {
	if value == "" {
		return nil
	}
	return value
}

func (d *draft) retry() {
	if !d.loading.Peek() && d.snapshot.Peek() == nil {
		d.load()
	}
}

// reload 在别处改动设置后重新读取。
func (d *draft) reload() {
	d.loaded = -1
	d.sync()
}

func (d *draft) keep(next doc) {
	d.snapshot.Set(next)
	if next != nil {
		d.cache[d.project] = next
	}
}

// follow 换上在别处改过的快照，草稿里没动过的设置随之更新，之后保存才不会写回旧值。
func (d *draft) follow(next doc) {
	before, edits := d.snapshot.Peek(), d.edits.Peek()
	d.keep(next)
	if edits != nil {
		d.edits.Set(rebase(edits, draftOf(before), draftOf(next)))
	}
}

// adopt 换上新快照。用户没有动过的设置跟随新值，改过的保留；submitted 为空时整份草稿重来。
func (d *draft) adopt(next, submitted doc) {
	d.keep(next)
	fresh := draftOf(next)
	if early := d.early.Peek(); early != nil {
		if early.draft.Theme != early.base.Theme {
			fresh["themePreference"] = early.draft.Theme
		}
		if early.draft.Font != early.base.Font {
			fresh["fontPreference"] = plain(early.draft.Font)
		}
		d.early.Set(nil)
	}
	if current := d.edits.Peek(); current != nil && submitted != nil {
		fresh = rebase(current, submitted, fresh)
	}
	d.edits.Set(fresh)
	d.saveError.Set("")
	d.state.Set(stateOf(next))
	d.settle()
}

func stateOf(snapshot doc) saveState {
	if at(snapshot, "pendingRecovery") != nil {
		return recoveryRequired
	}
	return clean
}

// settle 在改动后更新保存状态，告诉适配器设置里是否还有未保存的内容，并安排自动保存。
func (d *draft) settle() {
	if state := d.state.Peek(); state != saving && state != recoveryRequired {
		switch {
		case d.isInvalid():
			d.state.Set(invalid)
		case d.dirtyCount() > 0:
			d.state.Set(dirty)
		default:
			d.state.Set(clean)
		}
	}
	d.report()
	d.autosave()
}

// autosave 在改动停下后提交草稿。保存中又改的内容等这次结束后接着提交；任务运行中或填写有误时先留在草稿里，条件满足后再提交。
func (d *draft) autosave() {
	d.cancelAutosave()
	if d.held || !ui.Untrack(d.canSave) {
		return
	}
	wait := d.wait
	if wait == nil {
		wait = func(delay time.Duration, fn func()) func() { return after(d.client, delay, fn) }
	}
	d.pending = wait(autosaveDelay, func() {
		d.pending = nil
		d.saveAll()
	})
}

func (d *draft) cancelAutosave() {
	if d.pending != nil {
		d.pending()
		d.pending = nil
	}
}

// saveNow 不再等待，立即提交还在计时的改动。用于关闭窗口和 ⌘S。
func (d *draft) saveNow() {
	d.cancelAutosave()
	if !d.held {
		d.saveAll()
	}
}

// retry 在保存失败后由用户再试一次。
func (d *draft) retrySave() {
	d.held = false
	d.saveNow()
}

func (d *draft) report() {
	next := ui.Untrack(func() doc {
		return doc{"dirty": d.dirtyCount() > 0 || d.pendingEdits.Get() || d.state.Get() == saving, "canSave": d.canSave(), "open": d.active}
	})
	if !same(next, d.reported) {
		d.reported = next
		d.client.Run(nil, "settingsDraftState", next)
	}
}

// set 修改草稿里的一项。没有快照时没有可改的草稿。用户重新改动后，失败暂停的自动保存恢复。
func (d *draft) set(value any, path ...string) {
	if current := d.edits.Peek(); current != nil {
		d.held = false
		d.edits.Set(put(current, value, path...))
		d.settle()
	}
}

func (d *draft) clear(path ...string) {
	if current := d.edits.Peek(); current != nil {
		d.held = false
		d.edits.Set(drop(current, path...))
		d.settle()
	}
}

// get 读取草稿，会跟随变化更新。
func (d *draft) get(path ...string) any { return at(d.edits.Get(), path...) }

// saved 读取已保存的快照，会跟随变化更新。
func (d *draft) saved(path ...string) any { return at(d.snapshot.Get(), path...) }

// appearance 是当前应显示的主题和字体：草稿优先，其次是快照到达前的改动。
func (d *draft) appearance() desk.Appearance {
	if edits := d.edits.Get(); edits != nil {
		return as[desk.Appearance](doc{"themePreference": edits["themePreference"], "fontPreference": edits["fontPreference"]})
	}
	if early := d.early.Get(); early != nil {
		return early.draft
	}
	return d.hooks.appearance()
}

func (d *draft) preview(next desk.Appearance) { d.client.Run(d.fail, "previewAppearance", next) }

// setAppearance 立即预览，随自动保存写入。没有项目时没有草稿可言，直接保存。
func (d *draft) setAppearance(change func(*desk.Appearance)) {
	before := ui.Untrack(d.appearance)
	next := before
	change(&next)
	if next == before {
		return
	}
	switch {
	case d.project == "":
		d.state.Set(saving)
		method, value := "setThemePreference", any(next.Theme)
		if next.Font != before.Font {
			method, value = "setFontPreference", next.Font
		}
		d.client.Invoke(func(_ json.RawMessage, err error) {
			if err != nil {
				d.fail(err)
			}
			d.state.Set(clean)
			d.settle()
		}, method, value)
		return
	case d.edits.Peek() == nil:
		early := earlyAppearance{base: before}
		if current := d.early.Peek(); current != nil {
			early = *current
		}
		early.draft = next
		d.early.Set(&early)
		d.settle()
	default:
		d.set(next.Theme, "themePreference")
		d.set(plain(next.Font), "fontPreference")
	}
	d.preview(next)
}

// updateActivity 立即写入屏幕采集设置，不经过草稿。
func (d *draft) updateActivity(patch doc, done func(error)) {
	d.activityQueue.add(func(next func()) {
		current, project := d.snapshot.Peek(), d.project
		global := current == nil
		if global {
			current, project = d.global.Peek(), ""
		}
		if current == nil {
			done(errors.New("Activity 设置尚未加载完成。"))
			next()
			return
		}
		d.client.Invoke(func(result doc, err error) {
			if err == nil {
				if holder := d.snapshot.Peek(); !global && holder != nil {
					d.follow(merge(holder, result))
				} else if global {
					d.global.Set(result)
				}
				d.settle()
			} else {
				d.reload()
			}
			done(err)
			next()
		}, "activityUpdateSettings", patch, current["configRevision"], optional(project))
	})
}

// activity 是采集设置，没有项目时来自全局设置。
func (d *draft) activity() doc {
	if edits := d.edits.Get(); edits != nil {
		return fields(edits, "activity")
	}
	return fields(d.global.Get(), "activity")
}

func (d *draft) stageCredential(secret string, scope doc, done func(doc, error)) {
	d.client.Invoke(func(staged doc, err error) {
		if err == nil {
			d.credentials[str(staged, "handle")] = true
		}
		done(staged, err)
	}, "stageSettingsCredential", secret, scope)
}

func (d *draft) releaseAll() {
	var handles []string
	for handle := range d.credentials {
		handles = append(handles, handle)
	}
	clear(d.credentials)
	if len(handles) > 0 {
		d.client.Run(nil, "releaseSettingsCredentials", handles)
	}
}

func (d *draft) releaseCredential(handle string) {
	delete(d.credentials, handle)
	if edits := d.edits.Peek(); edits != nil {
		var kept []any
		for _, item := range list(edits, "models", "oauthCredentialHandles") {
			if item != any(handle) {
				kept = append(kept, item)
			}
		}
		d.set(orEmpty(kept), "models", "oauthCredentialHandles")
	}
	d.client.Run(nil, "releaseSettingsCredentials", []string{handle})
}

func orEmpty(items []any) []any {
	if items == nil {
		return []any{}
	}
	return items
}

// discard 放弃全部改动，外观回到已保存的样子。
func (d *draft) discard() {
	d.releaseAll()
	d.cancelAutosave()
	d.held = false
	d.early.Set(nil)
	if snapshot := d.snapshot.Peek(); snapshot != nil {
		d.adopt(snapshot, nil)
	}
	d.client.Run(d.fail, "previewAppearance", desk.Null)
	d.settle()
}

// register 登记一个有延迟写入的编辑器，离开页面或关闭前会先让它写完。
func (d *draft) register(flush func(done func(bool))) (remove func()) {
	d.nextEditor++
	id := d.nextEditor
	d.editors[id] = flush
	return func() { delete(d.editors, id) }
}

// flush 等待编辑器和模型保存全部完成，任何一项失败时回调 false。
func (d *draft) flush(done func(bool)) {
	failures := d.modelFailures
	var flushes []func(func(bool))
	for _, editor := range d.editors {
		flushes = append(flushes, editor)
	}
	var step func(int)
	step = func(i int) {
		if i == len(flushes) {
			d.models.whenIdle(func() { done(failures == d.modelFailures) })
			return
		}
		flushes[i](func(ok bool) {
			if !ok {
				done(false)
				return
			}
			step(i + 1)
		})
	}
	step(0)
}

// saveModels 立即保存模型设置。同一时间只有一次写入，update 总是基于最新快照计算。done 的结果为空表示页面已切换或没有执行。
func (d *draft) saveModels(update func(snapshot doc) doc, done func(result doc, err error)) {
	if done == nil {
		done = func(_ doc, err error) {
			if err != nil {
				d.fail(err)
			}
		}
	}
	base := d.snapshot.Peek()
	if base == nil {
		done(nil, errors.New("设置尚未加载完成。"))
		return
	}
	if d.state.Peek() == recoveryRequired {
		d.fail(errors.New("存在未恢复的保存事务，请先处理再修改模型配置。"))
		done(nil, nil)
		return
	}
	generation, selection := d.generation, selectionOnly(update(base))
	d.modelSaves++
	if selection {
		d.selections++
	}
	d.selecting.Set(d.selections == d.modelSaves)
	d.state.Set(saving)
	d.report()
	d.models.add(func(next func()) {
		finish := func(result doc, err error) {
			if str(result, "status") != "committed" {
				d.modelFailures++
			}
			if generation == d.generation {
				d.modelSaves--
				if selection {
					d.selections--
				}
				d.selecting.Set(d.modelSaves > 0 && d.selections == d.modelSaves)
				if d.modelSaves > 0 && d.state.Peek() != recoveryRequired {
					d.state.Set(saving)
				}
				d.settle()
			}
			done(result, err)
			next()
		}
		before := d.snapshot.Peek()
		switch {
		case before == nil || generation != d.generation:
			finish(nil, errors.New("设置页面已切换，请重新操作。"))
			return
		case at(before, "pendingRecovery") != nil:
			d.state.Set(recoveryRequired)
			finish(nil, errors.New("存在未恢复的保存事务，请先处理再修改模型配置。"))
			return
		}
		models := update(before)
		d.client.Invoke(func(result doc, err error) {
			if generation != d.generation {
				finish(nil, nil)
				return
			}
			d.state.Set(clean)
			if err == nil {
				d.modelsSaved(before, models, result)
			}
			finish(result, err)
		}, "saveSettings", before["projectId"], doc{
			"expectedPreferenceRevision": before["preferenceRevision"], "expectedConfigRevision": before["configRevision"], "models": models,
		})
	})
}

func (d *draft) modelsSaved(before, models, result doc) {
	current := d.snapshot.Peek()
	if current == nil {
		current = before
	}
	selection := selectionOnly(models)
	switch str(result, "status") {
	case "committed":
		next := committed(current, result)
		d.follow(next)
		d.state.Set(stateOf(next))
		// 已提交的登录凭据不再属于草稿。
		if used := list(models, "oauthCredentialHandles"); len(used) > 0 && d.edits.Peek() != nil {
			kept := slices.DeleteFunc(slices.Clone(list(d.edits.Peek(), "models", "oauthCredentialHandles")), func(handle any) bool { return slices.Contains(used, handle) })
			d.edits.Set(put(d.edits.Peek(), orEmpty(kept), "models", "oauthCredentialHandles"))
		}
		scope := "model-config"
		if selection {
			scope = "models"
		}
		d.hooks.committed(next, scope, nil)
	case "rolled_back":
		d.follow(restored(current, result))
		if !selection {
			d.fail(errors.New(reason(result, "模型设置已在其他位置更改，请重试", "模型设置保存失败，已恢复原设置")))
		}
	default:
		d.recover(result)
	}
}

func (d *draft) recover(result doc) {
	d.state.Set(recoveryRequired)
	d.saveError.Set(str(result, "message"))
	d.fail(errors.New(str(result, "message")))
}

// saveAll 提交草稿里改动过的部分。
func (d *draft) saveAll() {
	if !ui.Untrack(d.canSave) {
		return
	}
	snapshot, edits := d.snapshot.Peek(), d.edits.Peek()
	generation := d.generation
	d.state.Set(saving)
	d.report()
	finished := false
	finish := func(result doc, err error) {
		if finished {
			return
		}
		finished = true
		if generation != d.generation {
			return
		}
		d.state.Set(dirty)
		if err == nil {
			d.allSaved(snapshot, edits, result)
		} else {
			d.held = true
			d.saveError.Set(err.Error())
		}
		d.settle()
	}
	cancel := after(d.client, saveTimeout, func() {
		finish(nil, errors.New("保存超时，可能仍在后台完成；如状态未更新请重试。"))
	})
	d.client.Invoke(func(result doc, err error) {
		cancel()
		finish(result, err)
	}, "saveSettings", snapshot["projectId"], saveInput(snapshot, edits))
}

func (d *draft) allSaved(snapshot, edits, result doc) {
	current := d.snapshot.Peek()
	if current == nil {
		current = snapshot
	}
	switch str(result, "status") {
	case "committed":
		next := committed(current, result)
		clear(d.credentials)
		d.adopt(next, edits)
		scope := ""
		switch {
		case result["preferences"] != nil:
			scope = "preferences"
		case result["settings"] != nil:
			scope = "settings"
		}
		d.hooks.committed(next, scope, texts(result, "appliedFields"))
	case "rolled_back":
		next := restored(current, result)
		d.follow(next)
		d.preview(as[desk.Appearance](next))
		d.held = true
		d.saveError.Set(reason(result, "设置已在其他位置更改，请检查冲突后重试", "保存失败，已恢复原设置"))
	default:
		d.recover(result)
	}
}

func reason(result doc, conflict, failed string) string {
	switch {
	case str(result, "message") != "":
		return str(result, "message")
	case len(list(result, "conflicts")) > 0:
		return conflict
	}
	return failed
}

func merge(base doc, changes any) doc {
	next := base
	for key, value := range fields(changes) {
		next = put(next, value, key)
	}
	return next
}

// restored 是回滚后的快照，适配器只返回变化的部分时并入原来的内容。
func restored(base, result doc) doc {
	if snapshot := fields(result, "snapshot"); snapshot != nil {
		return snapshot
	}
	if result["settings"] != nil {
		return merge(base, result["settings"])
	}
	return merge(base, result["preferences"])
}

func committed(base, result doc) doc {
	if selection := fields(result, "modelSelection"); selection != nil && result["snapshot"] == nil {
		// 没有选择的模型在回执里是省略的，先去掉原来的值，否则改回自动选择后仍显示旧模型。
		models := maps.Clone(fields(base, "models"))
		for _, key := range []string{"toolModel", "toolModelThinking", "visionModel", "resolvedToolModel"} {
			delete(models, key)
		}
		return put(merge(base, selection), merge(models, selection["models"]), "models")
	}
	return restored(base, result)
}

// selectionOnly 表示只切换工具模型或视觉模型，不涉及连接和模型列表。
func selectionOnly(models doc) bool {
	chosen := false
	for key, value := range models {
		switch key {
		case "upserts", "removeAliases":
			if len(list(value)) > 0 {
				return false
			}
		case "toolModel", "toolModelThinking", "visionModel", "visionModelEnabled":
			chosen = true
		default:
			return false
		}
	}
	return chosen
}

func draftOf(snapshot doc) doc {
	if snapshot == nil {
		return nil
	}
	next := doc{
		"themePreference": snapshot["themePreference"], "fontPreference": snapshot["fontPreference"],
		"webSearch": webSearchInput(snapshot), "redaction": doc{"enabled": yes(snapshot, "redaction", "enabled")},
		"models": doc{"upserts": []any{}, "removeAliases": []any{}, "oauthCredentialHandles": []any{}, "modelProfiles": orDoc(at(snapshot, "models", "modelProfiles"))},
		"skills": skillInput(snapshot),
	}
	for _, key := range plainFields {
		next[key] = snapshot[key]
	}
	return next
}

func orDoc(value any) doc {
	if content := fields(value); content != nil {
		return content
	}
	return doc{}
}

func webSearchInput(snapshot doc) doc {
	source, next := fields(snapshot, "webSearch"), doc{}
	for _, key := range []string{"provider", "visibleBrowsing", "timeoutMs", "maxResults"} {
		if value, ok := source[key]; ok {
			next[key] = value
		}
	}
	return next
}

func skillInput(snapshot doc) doc {
	return doc{"globalDefaults": orDoc(at(snapshot, "skills", "globalDefaults")), "projectOverrides": orDoc(at(snapshot, "skills", "projectOverrides"))}
}

// rebase 把草稿移到新内容上：没改过的值跟随 after，改过的保留。逐项比较到最内层，列表当作一个整体。
func rebase(current, before, after doc) doc {
	next, keys := maps.Clone(after), maps.Clone(before)
	maps.Copy(keys, current)
	for key := range keys {
		mine, kept := current[key]
		old, had := before[key]
		if kept == had && same(mine, old) {
			continue
		}
		if a, b, c := fields(mine), fields(old), fields(after[key]); a != nil && b != nil && c != nil {
			next[key] = rebase(a, b, c)
		} else if kept {
			next[key] = mine
		} else {
			delete(next, key)
		}
	}
	return next
}

func modelsEdited(snapshot, edits doc) bool {
	models := fields(edits, "models")
	return len(list(models, "upserts")) > 0 || len(list(models, "removeAliases")) > 0 || models["defaultModel"] != nil ||
		len(list(models, "oauthCredentialHandles")) > 0 || !same(orDoc(models["modelProfiles"]), orDoc(at(snapshot, "models", "modelProfiles")))
}

// changes 是草稿相对快照改动过的字段，按提交时的名称。
func changes(snapshot, edits doc) []string {
	if snapshot == nil || edits == nil {
		return nil
	}
	var changed []string
	original := draftOf(snapshot)
	for _, key := range append([]string{"themePreference", "fontPreference", "webSearch", "redaction", "skills"}, plainFields...) {
		if !same(edits[key], original[key]) {
			changed = append(changed, key)
		}
	}
	if modelsEdited(snapshot, edits) {
		changed = append(changed, "models")
	}
	return changed
}

func (d *draft) changes() []string { return changes(d.snapshot.Get(), d.edits.Get()) }

func (d *draft) dirtyCount() int {
	if d.snapshot.Get() != nil && d.edits.Get() != nil {
		return len(d.changes())
	}
	count := 0
	if early := d.early.Get(); early != nil {
		if early.draft.Theme != early.base.Theme {
			count++
		}
		if early.draft.Font != early.base.Font {
			count++
		}
	}
	return count
}

// runtimeBlocked 表示任务运行期间不能保存共享设置。只改外观或只改本项目的技能开关不受影响。
func (d *draft) runtimeBlocked() bool {
	var shared []string
	changed := d.changes()
	for _, key := range changed {
		if key != "themePreference" && key != "fontPreference" {
			shared = append(shared, key)
		}
	}
	if len(changed) > 0 && len(shared) == 0 {
		return false
	}
	projectSkills := len(shared) == 1 && shared[0] == "skills" && same(d.get("skills", "globalDefaults"), orDoc(d.saved("skills", "globalDefaults")))
	return d.hooks.running() || read(d.hooks.TasksRunning) && !projectSkills
}

func (d *draft) isInvalid() bool {
	edits := d.edits.Get()
	return edits != nil && !valid(edits)
}

func (d *draft) canSave() bool {
	state := d.state.Get()
	return d.active && d.edits.Get() != nil && d.dirtyCount() > 0 && !d.runtimeBlocked() && !d.isInvalid() && state != saving && state != recoveryRequired
}

// stuck 表示有改动没能保存：任务运行中、填写有误、保存失败或等待恢复。正在保存或等待自动保存的不算。
func (d *draft) stuck() bool {
	return d.dirtyCount() > 0 && (d.saveError.Get() != "" || !d.canSave() && d.state.Get() != saving)
}

// busy 表示任务运行中，共享的运行设置暂时不能改。
func (d *draft) busy() bool { return d.hooks.running() || read(d.hooks.TasksRunning) }

// locked 表示上次保存等待恢复，设置暂时不能改。随改随存，保存中继续改动由 adopt 保留并接着提交，不必锁住，否则每次改动后控件都会闪成不可用。
func (d *draft) locked() bool { return d.state.Get() == recoveryRequired }

type limit struct {
	name      string
	low, high float64
	whole     bool
}

var (
	compactionLimits = []limit{{"triggerPercent", 0.5, 0.95, false}, {"keepRecentMessages", 1, 500, true}, {"reserveTokens", 256, 262_144, true}, {"keepRecentTokens", 256, 1_000_000, true}, {"maxSummaryTokens", 256, 32_768, true}}
	chatLimits       = []limit{{"temperature", 0, 2, false}, {"maxOutputTokens", 256, 131_072, true}}
	memoryLimits     = []limit{{"temporaryTtl", 1, maxMemoryDays, true}, {"archiveRetentionDays", 1, maxMemoryDays, true}, {"llmBatchSize", 1, maxMergeBatch, true}}
	activityLimits   = []limit{{"captureDebounceMs", 0, 30_000, false}, {"heartbeatMs", 0, 300_000, false}, {"idleTimeoutMs", 0, 600_000, false}, {"inputPauseMs", 0, 5_000, false}, {"visualPollMs", 0, 30_000, false}, {"browserPollIntervalMs", 0, 600_000, false}, {"jpegQuality", 0, 100, false}, {"ocrEveryNFrames", 0, 20, false}}
)

func inLimits(content doc, limits []limit) bool {
	for _, limit := range limits {
		value, ok := content[limit.name].(float64)
		if ok && (!within(value, limit.low, limit.high) || limit.whole && !whole(value)) {
			return false
		}
	}
	return true
}

func valid(edits doc) bool {
	return invalidPage(edits) == ""
}

// invalidPage 返回第一个存在无效设置的页面名称，全部合法时返回空串。
func invalidPage(edits doc) string {
	agent := fields(edits, "subagent")
	if yes(agent, "enabled") && blank(str(agent, "model")) && (str(agent, "runtime") == "codex" || str(agent, "runtime") == "acp" && blank(str(agent, "providerAlias"))) {
		return "通用"
	}
	if !inLimits(fields(edits, "compaction"), compactionLimits) || !inLimits(fields(edits, "chatParams"), chatLimits) {
		return "聊天偏好"
	}
	if !inLimits(fields(edits, "memory"), memoryLimits) {
		return "记忆"
	}
	activity := fields(edits, "activity")
	storage := num(activity, "maxStorageMb")
	if !inLimits(activity, activityLimits) || len(list(activity, "ocrLanguages")) == 0 || !whole(storage) || !within(storage, minStorageMB, maxStorageMB) || blank(str(activity, "outputDirectory")) {
		return "Computer History"
	}
	return ""
}

func (d *draft) invalidPage() string {
	edits := d.edits.Get()
	if edits == nil {
		return ""
	}
	return invalidPage(edits)
}

func saveInput(snapshot, edits doc) doc {
	input := doc{"expectedPreferenceRevision": snapshot["preferenceRevision"], "expectedConfigRevision": snapshot["configRevision"]}
	for _, key := range changes(snapshot, edits) {
		input[key] = edits[key]
	}
	return input
}
