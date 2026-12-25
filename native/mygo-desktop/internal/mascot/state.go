// Package mascot 画 Biny 这个人物：立绘按深度变形，五官每帧重画，表情随情绪、疲劳和正在做的事变化。
//
// 分层素材在 assets 里，从 build/icon-source.png 切出，坐标都是原稿像素（1254 × 1254）。
package mascot

// State 是后台算好的三个值，取值见 src/runtime/personalPresence.ts。零值表示醒着、没事、平静。
type State struct {
	// Vital 是 awake、tired、sleepy 或 sleeping。
	Vital string `json:"vital"`
	// Act 是 idle、music、think、speak、work、wait、done、fail；listen（正在给它打字）由界面补上。
	Act string `json:"act"`
	// Mood 是 calm、content、happy、excited、shy、surprised、nervous、annoyed、low 或 upset。
	Mood string `json:"mood"`
}

var (
	vitalText = map[string]string{"tired": "有点累", "sleepy": "犯困", "sleeping": "睡着"}
	actText   = map[string]string{
		"listen": "在听", "music": "听歌", "think": "在想", "speak": "在说", "work": "在干活", "wait": "等你", "done": "做完了", "fail": "没做成",
	}
)

// Text 是名字加一句状态；醒着又没事时只有名字。
func (s State) Text() string {
	text := "Biny"
	vital, act := vitalText[s.Vital], actText[s.Act]
	if s.Vital == "sleeping" && s.Act == "work" {
		act = "后台在跑"
	}
	if vital != "" {
		text += "，" + vital
	}
	if act != "" {
		if vital != "" {
			return text + " · " + act
		}
		text += "，" + act
	}
	return text
}
