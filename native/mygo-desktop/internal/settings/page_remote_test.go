package settings

import (
	"testing"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
	"github.com/egoist/mygo/ui"
)

func TestRemoteAccessPage(t *testing.T) {
	r := newRig(t, 1440, 920)
	status := remoteAccessStatus{
		State: "disabled", Relay: "https://relay.biny.online", OfficialRelay: true, HostName: "demo",
		Devices:    []remoteDevice{{ID: "d1", Name: "iPhone", App: "Biny iOS", LastSeen: "2026-12-17T08:00:00Z", RemoteControl: "ask"}},
		Persistent: true,
	}
	r.backend.set("remotePairingQRCode", qrPlaceholder(t))
	r.backend.set("remoteAccessStatus", func([]any) any { return status })
	r.backend.set("remoteAccessStart", func([]any) any {
		status.State = "connected"
		status.PairingURL = "biny://pair?code=abc"
		return status
	})
	r.backend.set("remoteAccessStop", func([]any) any {
		status.State = "disabled"
		status.PairingURL = ""
		return status
	})
	r.backend.set("remoteAccessSetHostName", func(args []any) any {
		status.CustomHostName = args[0].(string)
		return status
	})
	r.backend.set("remoteAccessSetRelay", func(args []any) any {
		if _, ok := args[0].(string); !ok {
			status.OfficialRelay = true
			status.Relay = "https://relay.biny.online"
		} else {
			status.OfficialRelay = false
			status.Relay = args[0].(string)
		}
		return status
	})
	r.backend.set("remoteAccessSetToken", func(args []any) any {
		status.HasToken = !yes(args[0], "$null")
		return status
	})
	r.backend.set("remoteAccessRegenerate", func([]any) any {
		status.PairingURL = "biny://pair?code=new"
		return status
	})
	r.backend.set("remoteAccessRemoveDevice", func([]any) any {
		status.Devices = nil
		return status
	})
	r.backend.set("remoteAccessSetRemoteControl", func(args []any) any {
		status.Devices[0].RemoteControl = args[1].(string)
		return status
	})
	hosts := remoteHostsSnapshot{
		Hosts:     []remoteHost{{ID: "h1", Name: "devbox", SSHTarget: "dev@box", Port: 2222, Status: remoteHostStatus{State: "unknown"}, ProjectCount: 1}},
		SSHConfig: []remoteHostCandidate{{Alias: "nas", Hostname: "nas.local", User: "me", Port: 22}},
	}
	r.backend.set("remoteHosts", func([]any) any { return hosts })
	r.backend.set("remoteHostCreate", func(args []any) any {
		hosts.Hosts = append(hosts.Hosts, remoteHost{ID: "h2", Name: "nas", SSHTarget: args[0].(map[string]any)["sshTarget"].(string), Status: remoteHostStatus{State: "unknown"}})
		return hosts
	})
	r.backend.set("remoteHostTest", func([]any) any {
		hosts.Hosts[0].Status = remoteHostStatus{State: "connected", LatencyMs: 12}
		return hosts
	})
	r.backend.set("remoteHostRemove", func([]any) any {
		hosts.Hosts = hosts.Hosts[:1]
		return hosts
	})
	r.backend.set("remoteHostBrowse", func(args []any) any {
		if len(args) > 1 && args[1] == "/home/dev/src" {
			return remoteDirectory{Path: "/home/dev/src"}
		}
		return remoteDirectory{Path: "/home/dev", Entries: []remoteDirectoryEntry{{Name: "src", IsDirectory: true}}}
	})
	r.backend.set("remoteHostOpenProject", func(args []any) any {
		return desk.Workspace{Project: desk.Project{ID: "p1", Name: "remote-demo", Path: "/home/dev/src"}}
	})
	var opened desk.Workspace
	r.c.hooks.OpenWorkspace = func(workspace desk.Workspace) { opened = workspace }

	r.open("聊天")
	r.c.draft.set(4096.0, "chatParams", "maxOutputTokens")
	r.open("远程访问")
	r.want("已停用", "允许手机连接", "devbox", "dev@box:2222", "nas")
	r.click("允许手机连接")
	r.want("已连接", "配对链接")
	r.last("remoteAccessStart")
	r.enter("设备名称", "My Mac")
	r.press(ui.KeyEnter)
	if args := r.last("remoteAccessSetHostName"); len(args) != 1 || args[0] != "My Mac" {
		t.Fatal(args)
	}
	r.click("显示")
	r.want("biny://pair?code=abc")
	r.click("重新生成")
	r.clickIn("重新生成配对码？", "重新生成")
	if r.has("biny://pair?code=new") {
		t.Fatal("换码后不应继续显示密钥")
	}
	r.click("显示")
	if r.last("remotePairingQRCode")[0] != "biny://pair?code=new" {
		t.Fatal("二维码未更新")
	}
	r.click("移除 iPhone")
	r.clickIn("移除「iPhone」？", "移除")
	r.last("remoteAccessRemoveDevice")
	r.click("自建中继")
	r.enter("中继地址", "https://relay.example.com")
	r.click("使用")
	if args := r.last("remoteAccessSetRelay"); len(args) != 1 || args[0] != "https://relay.example.com" {
		t.Fatal(args)
	}
	r.enter("中继令牌", "secret")
	if field, ok := r.control("中继令牌", fieldRoles...); !ok || !field.Password || field.Value == "secret" {
		t.Fatal("中继令牌应使用密码输入框并隐藏原文")
	}
	r.click("保存")
	if args := r.last("remoteAccessSetToken"); len(args) != 1 || args[0] != "secret" {
		t.Fatal(args)
	}
	r.click("清除")
	r.clickIn("清除中继令牌？", "清除")
	if args := r.last("remoteAccessSetToken"); !yes(args[0], "$null") {
		t.Fatal("清除令牌需要显式 null", args)
	}
	r.click("Biny 中继")
	r.clickIn("切回 Biny 中继？", "切换")
	if args := r.last("remoteAccessSetRelay"); !yes(args[0], "$null") {
		t.Fatal("恢复默认中继需要显式 null", args)
	}
	r.click("测试连接")
	r.want("已连接")
	r.click("浏览目录")
	r.want("/home/dev", "src")
	r.click("进入")
	r.want("/home/dev/src")
	// 打开项目会关掉设置，有未保存的更改时先问。
	r.click("打开此目录为项目")
	if opened.Project.ID != "" {
		t.Fatal("没有询问就丢掉了未保存的更改")
	}
	r.clickIn("有未保存的更改，确定要关闭吗？", "关闭")
	if opened.Project.ID != "p1" {
		t.Fatalf("未打开远程项目：%+v", opened)
	}
	r.open("远程访问")
	r.click("添加 nas")
	if args := r.last("remoteHostCreate"); str(args[0], "sshTarget") != "nas" {
		t.Fatal(args)
	}
	r.shot("remote-access")
}
