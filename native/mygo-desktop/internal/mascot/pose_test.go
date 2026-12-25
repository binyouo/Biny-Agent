package mascot

import (
	"encoding/json"
	"math"
	"os"
	"testing"
)

// 姿势样例由最初的桌面实现生成，公式有意改动时要一起更新。
func TestPosesMatchSamples(t *testing.T) {
	var samples struct {
		Spring map[string]float64
		Cases  []struct {
			State
			Time float64
			Pose map[string]float64
		}
	}
	data, err := os.ReadFile("testdata/poses.json")
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(data, &samples); err != nil {
		t.Fatal(err)
	}
	if len(samples.Cases) == 0 {
		t.Fatal("没有样例")
	}
	same := func(name string, got pose, want map[string]float64) {
		t.Helper()
		if len(want) != len(parameters) {
			t.Fatalf("%s 有 %d 个参数，样例有 %d 个", name, len(parameters), len(want))
		}
		for _, parameter := range parameters {
			if value := *parameter.value(&got); math.Abs(value-want[parameter.name]) > 1e-4 {
				t.Errorf("%s 的 %s 是 %.5f，应为 %.5f", name, parameter.name, value, want[parameter.name])
			}
		}
	}
	for _, sample := range samples.Cases {
		same(sample.Vital+"/"+sample.Act+"/"+sample.Mood, compose(sample.State, sample.Time), sample.Pose)
	}
	s := springs{value: compose(State{}, 0)}
	target := compose(State{Vital: "sleeping"}, 0)
	s.step(target, 0.03)
	s.step(target, 0.1)
	same("弹簧", s.value, samples.Spring)
}

func TestReactions(t *testing.T) {
	a := actor{random: func() float64 { return 0.5 }}
	run := func(vital string, from, seconds float64) pose {
		var last frame
		for now := from; now < from+seconds; now += 0.03 {
			last = a.frame(State{Vital: vital}, now, 0.03, false)
		}
		return last.pose
	}
	check := func(ok bool, what string) {
		t.Helper()
		if !ok {
			t.Error(what)
		}
	}
	run("awake", 0, 1)
	a.tap("awake", 1)
	check(run("awake", 1, 0.6).smile > 0.5, "醒着点一下没有笑")
	check(run("awake", 1.6, 2.4).smile < 0.1, "笑完没有恢复")
	run("sleeping", 4, 2)
	a.tap("sleeping", 6)
	check(run("sleeping", 6, 1).wink < -0.3, "睡着点一下没有睁眼")
	check(math.Abs(run("sleeping", 7, 3).wink) < 0.01, "看完没有接着睡")
	check(run("awake", 10, 0.9).mouth > 0.7, "醒来没有打哈欠")
	still := actor{seed: 3, random: a.random}
	first := still.frame(State{}, 10, 0.03, true)
	check(first == still.frame(State{}, 25, 0.03, true), "减弱动态效果时画面仍在变")
}

func TestStateText(t *testing.T) {
	for _, item := range []struct {
		state State
		want  string
	}{
		{State{}, "Biny"},
		{State{"awake", "idle", "happy"}, "Biny"},
		{State{"tired", "work", "calm"}, "Biny，有点累 · 在干活"},
		{State{"sleeping", "work", "calm"}, "Biny，睡着 · 后台在跑"},
		{State{"awake", "listen", "calm"}, "Biny，在听"},
	} {
		if got := item.state.Text(); got != item.want {
			t.Errorf("%+v 显示为 %q，应为 %q", item.state, got, item.want)
		}
	}
}
