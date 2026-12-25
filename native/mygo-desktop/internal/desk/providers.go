package desk

import (
	_ "embed"
	"encoding/json"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"sync"
)

//go:embed providers.json
var providersJSON []byte

// CatalogModel 是目录或接口返回的一个模型。
type CatalogModel struct {
	ID                      string         `json:"id"`
	DisplayName             string         `json:"displayName"`
	SupportsThinking        bool           `json:"supportsThinking"`
	SupportsTools           *bool          `json:"supportsTools,omitempty"`
	ParallelToolCalls       *bool          `json:"parallelToolCalls,omitempty"`
	ReasoningStream         *bool          `json:"reasoningStream,omitempty"`
	ReasoningSummary        *bool          `json:"reasoningSummary,omitempty"`
	SupportsVision          *bool          `json:"supportsVision,omitempty"`
	SupportsAudio           *bool          `json:"supportsAudio,omitempty"`
	ContextWindow           int            `json:"contextWindow,omitempty"`
	ContextWindowIsFallback bool           `json:"contextWindowIsFallback,omitempty"`
	MaxInputTokens          int            `json:"maxInputTokens,omitempty"`
	MaxOutputTokens         int            `json:"maxOutputTokens,omitempty"`
	Limits                  map[string]any `json:"limits,omitempty"`
	ThinkingLevelMap        map[string]any `json:"thinkingLevelMap,omitempty"`
	APIBackend              string         `json:"apiBackend,omitempty"`
	Manual                  bool           `json:"isManual,omitempty"`
}

// CatalogItem 是供应商目录里的一种接入方式，字段含义与 providerCatalog.ts 相同。
type CatalogItem struct {
	ID             string         `json:"id"`
	Type           string         `json:"value"`
	Alias          string         `json:"alias"`
	Label          string         `json:"label"`
	Description    string         `json:"description"`
	Badge          string         `json:"badge,omitempty"`
	Mode           string         `json:"connectionMode"`
	ACPCommand     string         `json:"acpCommand,omitempty"`
	ACPArgs        []string       `json:"acpArgs,omitempty"`
	ACPSetup       *ACPSetup      `json:"acpSetup,omitempty"`
	LoginProvider  string         `json:"loginProvider,omitempty"`
	BaseURL        string         `json:"baseUrl"`
	RequiresAPIKey bool           `json:"requiresApiKey"`
	Protocol       string         `json:"protocol,omitempty"`
	IconTone       string         `json:"iconTone"`
	IconID         string         `json:"iconId,omitempty"`
	APIFormat      string         `json:"apiFormat,omitempty"`
	APIKeyURL      string         `json:"apiKeyUrl,omitempty"`
	Models         []CatalogModel `json:"models"`
}

// ACPSetup 是本地外部 Agent 的安装和登录命令。
type ACPSetup struct {
	InstallCommand string `json:"installCommand,omitempty"`
	LoginCommand   string `json:"loginCommand"`
	DocsURL        string `json:"docsUrl"`
	// Npx 表示没有安装时会用 npx 启动，不必先安装。
	Npx bool `json:"npx,omitempty"`
}

// APIFormat 是自定义连接可选的接口格式。
type APIFormat struct {
	ID                 string `json:"id"`
	Label              string `json:"label"`
	Description        string `json:"description"`
	Protocol           string `json:"protocol"`
	APIBackend         string `json:"apiBackend"`
	BaseURLPlaceholder string `json:"baseUrlPlaceholder"`
	DefaultBaseURL     string `json:"defaultBaseUrl,omitempty"`
}

type providerData struct {
	Catalog    []CatalogItem     `json:"catalog"`
	TypeLabels map[string]string `json:"typeLabels"`
	APIFormats []APIFormat       `json:"apiFormats"`
}

var providers = sync.OnceValue(func() (data providerData) {
	if err := json.Unmarshal(providersJSON, &data); err != nil {
		panic(err)
	}
	return data
})

// ProviderCatalog 是内置的全部接入方式，按显示顺序排列，调用方不得修改。
func ProviderCatalog() []CatalogItem { return providers().Catalog }

// APIFormats 是全部接口格式。
func APIFormats() []APIFormat { return providers().APIFormats }

// ProviderTypeLabel 是一类供应商的通用名称，不认识时为空。
func ProviderTypeLabel(providerType string) string { return providers().TypeLabels[providerType] }

// CatalogFor 找出连接对应的内置接入方式。有地址时按地址识别，否则按别名，类型下只有一种时直接采用。
func CatalogFor(provider, providerType, baseURL string) *CatalogItem {
	catalog := ProviderCatalog()
	if baseURL != "" {
		endpoint := endpointIdentity(baseURL)
		for i, item := range catalog {
			if (item.Type == providerType || providerType == "openai-compatible" && item.Mode == "api") && endpointIdentity(item.BaseURL) == endpoint {
				return &catalog[i]
			}
		}
		return nil
	}
	var named, known []*CatalogItem
	for i, item := range catalog {
		if item.Type != providerType {
			continue
		}
		if item.Alias == provider {
			named = append(named, &catalog[i])
		}
		if item.ID != "openai-compatible" {
			known = append(known, &catalog[i])
		}
	}
	switch {
	case len(named) == 1:
		return named[0]
	case len(known) == 1:
		return known[0]
	}
	return nil
}

// endpointIdentity 让大小写、默认端口和末尾斜杠不同的同一地址相等。
func endpointIdentity(address string) string {
	trimmed := strings.TrimSpace(address)
	parsed, err := url.Parse(trimmed)
	if trimmed == "" || err != nil || parsed.Scheme == "" || parsed.Host == "" {
		return strings.ToLower(strings.TrimRight(trimmed, "/"))
	}
	scheme, host := strings.ToLower(parsed.Scheme), strings.ToLower(parsed.Host)
	host = strings.TrimSuffix(host, map[string]string{"http": ":80", "https": ":443"}[scheme])
	identity := scheme + "://" + host + strings.TrimRight(parsed.EscapedPath(), "/")
	if parsed.RawQuery != "" {
		identity += "?" + parsed.RawQuery
	}
	return identity
}

// ProviderInfo 是一个连接在界面上的名称和图标。
type ProviderInfo struct {
	Label, IconID, Tone, Host, BaseURL string
	// Catalog 是对应的内置接入方式，自定义连接为 nil。
	Catalog *CatalogItem
	name    string
}

// ProviderOf 汇总连接的显示信息。baseURL 为空时采用内置地址。
func ProviderOf(provider, providerType, baseURL string) ProviderInfo {
	info := ProviderInfo{Label: ProviderTypeLabel(providerType), Tone: providerType, BaseURL: baseURL, Catalog: CatalogFor(provider, providerType, baseURL), name: provider}
	if item := info.Catalog; item != nil {
		info.Label, info.Tone = item.Label, item.IconTone
		if baseURL == "" {
			info.BaseURL = item.BaseURL
		}
	}
	if info.Label == "" {
		info.Label = provider
	}
	if parsed, err := url.Parse(info.BaseURL); err == nil {
		info.Host = parsed.Host
	}
	info.IconID = info.IconFor("")
	return info
}

// IconFor 决定品牌图标：内置接入方式始终用自带图标，自定义连接先用用户挑选的 custom，再按名字识别。
func (i ProviderInfo) IconFor(custom string) string {
	switch {
	case i.Catalog != nil && i.Catalog.IconID != "":
		return i.Catalog.IconID
	}
	return NamedIcon(custom, i.name)
}

// NamedIcon 是自定义连接的图标：先用用户挑选的 custom，没有时按名字识别，都没有时为空。
func NamedIcon(custom, name string) string {
	if custom != "" {
		return custom
	}
	return matchIcon(providerNameIcons, strings.ToLower(name))
}

type iconPattern struct {
	pattern *regexp.Regexp
	icon    string
}

func matchIcon(patterns []iconPattern, name string) string {
	if at := slices.IndexFunc(patterns, func(p iconPattern) bool { return p.pattern.MatchString(name) }); at >= 0 {
		return patterns[at].icon
	}
	return ""
}

// 走兼容接口、不在目录里的网关和聚合服务，按名字认出品牌。
var providerNameIcons = []iconPattern{{regexp.MustCompile(`magpie`), "Magpie"}, {regexp.MustCompile(`opencode`), "OpenCode"}}

var modelFamilyIcons = []iconPattern{
	{regexp.MustCompile(`deepseek`), "DeepSeek"}, {regexp.MustCompile(`claude`), "Claude"}, {regexp.MustCompile(`^(gpt|chatgpt|codex|o\d)(\b|-|$)`), "OpenAI"},
	{regexp.MustCompile(`gemma`), "Gemma"}, {regexp.MustCompile(`gemini`), "Gemini"}, {regexp.MustCompile(`qwen|qwq`), "Qwen"}, {regexp.MustCompile(`glm`), "ChatGLM"},
	{regexp.MustCompile(`kimi|moonshot`), "Kimi"}, {regexp.MustCompile(`grok`), "Grok"}, {regexp.MustCompile(`mistral|mixtral|codestral|devstral|magistral`), "Mistral"},
	{regexp.MustCompile(`llama`), "Meta"}, {regexp.MustCompile(`minimax`), "Minimax"}, {regexp.MustCompile(`doubao`), "Doubao"}, {regexp.MustCompile(`hunyuan`), "Hunyuan"},
	{regexp.MustCompile(`ernie`), "Wenxin"},
}

// ModelIconID 按模型名认出模型家族的图标，认不出时为空。
func ModelIconID(model string) string {
	name := strings.ToLower(model)
	return matchIcon(modelFamilyIcons, name[strings.LastIndexByte(name, '/')+1:])
}
