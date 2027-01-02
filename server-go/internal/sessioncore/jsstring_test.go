package sessioncore

import (
	"reflect"
	"testing"
)

func TestToLowerJSCases(t *testing.T) {
	cases := []struct {
		in   string
		want string
	}{
		{"ABC", "abc"},
		{"\u0130", "i\u0307"},
		{"\u1e9e", "\u00df"},
		{"\U00010400", "\U00010428"},
		{"\u03a3", "\u03c3"},
		{"\u039f\u03a3", "\u03bf\u03c2"},
		{"\u039f\u03a3\u0391", "\u03bf\u03c3\u03b1"},
		{"\u0391\u03a3.", "\u03b1\u03c2."},
		{"\u0391\u03a3\u0301", "\u03b1\u03c2\u0301"},
		{"\u0391\u03a3\u0301\u0391", "\u03b1\u03c3\u0301\u03b1"},
		{"\u0391\u03a3'", "\u03b1\u03c2'"},
		{"\u0391\u03a3\u00ad", "\u03b1\u03c2\u00ad"},
		{"\u0391\u03a3\u200d\u0391", "\u03b1\u03c3\u200d\u03b1"},
	}
	for _, tc := range cases {
		if got := ToLowerJS(tc.in); got != tc.want {
			t.Errorf("ToLowerJS(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestTrimJSSpaces(t *testing.T) {
	spaces := []rune{0x09, 0x0A, 0x0B, 0x0C, 0x0D, 0x20, 0xA0, 0x1680,
		0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200A,
		0x2028, 0x2029, 0x202F, 0x205F, 0x3000, 0xFEFF}
	for _, r := range spaces {
		if !IsJSSpace(r) {
			t.Errorf("IsJSSpace(U+%04X) = false", r)
		}
		if got := TrimJS(string(r) + "x" + string(r)); got != "x" {
			t.Errorf("TrimJS around U+%04X = %q", r, got)
		}
	}
	for _, r := range []rune{0x0085, 0x180E, 0x200B} {
		if IsJSSpace(r) {
			t.Errorf("IsJSSpace(U+%04X) = true", r)
		}
		if got := TrimJS(string(r) + "x"); got != string(r)+"x" {
			t.Errorf("TrimJS stripped U+%04X: %q", r, got)
		}
	}
}

func TestTokenizeMemoryText(t *testing.T) {
	cases := []struct {
		in   string
		max  int
		want []string
	}{
		{"Hello, WORLD! hello", 64, []string{"hello", "world"}},
		{"a b ab c_d $x/y.z-1", 64, []string{"ab", "c_d", "$x/y.z-1"}},
		{"\u4e2d\u6587", 64, []string{"\u4e2d\u6587"}},
		{"\u4e2d", 64, []string{"\u4e2d"}},
		{"\u4e2d\u6587\u5b57", 64, []string{"\u4e2d\u6587", "\u6587\u5b57"}},
		{"\u4e2d\u6587", 1, []string{"\u4e2d\u6587"}},
		{"\u3042\u3044", 64, []string{"\u3042\u3044"}},
		{"\U0001f600 abc", 64, []string{"abc"}},
		{"\u0130stanbul", 64, []string{"stanbul"}},
		{"ABC abc", 64, []string{"abc"}},
	}
	for _, tc := range cases {
		got := TokenizeMemoryText(tc.in, tc.max)
		if !reflect.DeepEqual(got, tc.want) {
			t.Errorf("TokenizeMemoryText(%q, %d) = %q, want %q", tc.in, tc.max, got, tc.want)
		}
	}
}

func TestPublicAssistantMessage(t *testing.T) {
	cases := []struct {
		name string
		in   string
		want string
	}{
		{"plain", "hello", "hello"},
		{"think block", "<think>secret</think>answer", "answer"},
		{"thinking block", "<thinking>\nsecret\n</thinking>\nanswer", "\nanswer"},
		{"multiline think", "before\n<think>\nsecret\n</think>\nafter", "before\n\nafter"},
		{"unclosed think", "before\n<think>\nsecret", "before\n"},
		{"fence keeps tags", "```\n<think>keep</think>\n```", "```\n<think>keep</think>\n```"},
		{"notification block", "a<biny_notification>hidden</biny_notification>b", "ab"},
		{"notification open truncates", "answer<biny_notification>partial", "answer"},
		{"notification suffix", "answer<biny_notif", "answer"},
		{"notification suffix unicode ws", "answer\u00a0<biny_notif", "answer\u00a0"},
		{"closing tag stops", "</think> tail", ""},
		{"indented close stops", "  </thinking> tail", ""},
	}
	for _, tc := range cases {
		if got := PublicAssistantMessage(tc.in); got != tc.want {
			t.Errorf("%s: PublicAssistantMessage(%q) = %q, want %q", tc.name, tc.in, got, tc.want)
		}
	}
}
