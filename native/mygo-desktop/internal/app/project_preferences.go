package app

import (
	"strconv"

	st "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/kit"
)

// projectTarget 是正在改说明的项目。
type projectTarget struct{ ID, Name string }

func (p projectTarget) title() string { return "「" + p.Name + "」的项目说明" }

// projectPreferences 是写给这个项目的说明，以及派出去的事同时做几件、默认用哪个模型。
type projectPreferences struct {
	Instructions string `json:"instructions"`
	Concurrency  int    `json:"concurrency"`
	Model        string `json:"model"`
}

type loadedPreferences struct {
	projectPreferences
	Models []struct {
		Alias string `json:"alias"`
		Label string `json:"label"`
	} `json:"models"`
}

const maxProjectConcurrency = 6

func (s *Store) projectPreferencesDialog(target projectTarget, dismiss func()) {
	loaded, text := ui.NewSignal(false), ui.NewSignal("")
	concurrency, model := ui.NewSignal("3"), ui.NewSignal("")
	models := ui.NewSignalFunc([]kit.SelectOption{{Label: "跟随当前选的模型"}}, nil)
	failure, saving := ui.NewSignal(""), ui.NewSignal(false)
	s.client.Invoke(func(current loadedPreferences, err error) {
		if err != nil {
			failure.Set(err.Error())
			return
		}
		options, known := models.Peek(), current.Model == ""
		for _, item := range current.Models {
			options = append(options, kit.SelectOption{Value: item.Alias, Label: item.Label})
			known = known || item.Alias == current.Model
		}
		if !known {
			options = append(options, kit.SelectOption{Value: current.Model, Label: current.Model + "（已不可用）"})
		}
		models.Set(options)
		text.Set(current.Instructions)
		concurrency.Set(strconv.Itoa(current.Concurrency))
		model.Set(current.Model)
		loaded.Set(true)
	}, "projectPreferences", target.ID)
	save := func() {
		if saving.Peek() || !loaded.Peek() {
			return
		}
		saving.Set(true)
		failure.Set("")
		count, _ := strconv.Atoi(concurrency.Peek())
		s.client.Invoke(func(_ any, err error) {
			saving.Set(false)
			if err != nil {
				failure.Set(err.Error())
				return
			}
			dismiss()
		}, "projectPreferencesSave", target.ID, projectPreferences{Instructions: text.Peek(), Concurrency: count, Model: model.Peek()})
	}
	waiting := func() bool { return !loaded.Get() || saving.Get() }

	kit.Header(target.title(), dismiss)
	ui.Column().Style(st.Padding(16), st.Gap(14)).Children(func() {
		area := ui.TextAreaBase(text).Lines(5, 14).MaxLength(8000).Placeholder("例如：界面文字都用中文。改完跑一遍测试。不要动 legacy 目录。").Label("项目说明").FocusRing(false)
		area.Style(kit.FieldStyle, st.Width(st.Fill), st.MinHeight(120), st.LineHeight(1.55)).Disabled(waiting)
		ui.Current().After(0, func() { area.AutoFocus() })
		hintText("这个项目里的对话和派出去的事都照着做，只存在这台电脑上，不进仓库。也可以在项目对话里说「以后都……」，Biny 会记到这里。")
		ui.Row().Style(st.Gap(12)).Children(func() {
			ui.Column().Style(kit.Grow).Children(func() {
				labelled("同时最多做几件", func() {
					kit.Select("同时最多做几件", func() []kit.SelectOption {
						var options []kit.SelectOption
						for n := 1; n <= maxProjectConcurrency; n++ {
							options = append(options, kit.SelectOption{Value: strconv.Itoa(n), Label: strconv.Itoa(n) + " 件"})
						}
						return options
					}, concurrency.Get, concurrency.Set).Disabled(waiting)
				})
			})
			ui.Column().Style(kit.Grow).Children(func() {
				labelled("派出去的事用的模型", func() {
					kit.Select("派出去的事用的模型", models.Get, model.Get, model.Set).Disabled(waiting)
				})
			})
		})
		hintText("模型只对之后派出的事生效，已经开始的不换。")
		kit.ErrorText(failure)
		kit.Actions(func() {
			kit.GhostButton("取消", dismiss).Disabled(saving)
			kit.PrimaryButton("保存", save).Disabled(waiting).Busy(saving)
		})
	})
}
