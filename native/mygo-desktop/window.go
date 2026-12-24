package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"slices"

	"github.com/egoist/mygo"
)

// dialogOptions 是对话框请求里用到的字段，名称与桌面接口一致。
type dialogOptions struct {
	Type        string `json:"type"`
	Title       string `json:"title"`
	Message     string `json:"message"`
	Detail      string `json:"detail"`
	DefaultPath string `json:"defaultPath"`
	ButtonLabel string `json:"buttonLabel"`
	Filters     []struct {
		Name       string   `json:"name"`
		Extensions []string `json:"extensions"`
	} `json:"filters"`
	Properties    []string `json:"properties"`
	Buttons       []string `json:"buttons"`
	DefaultButton int      `json:"defaultId"`
	CancelButton  *int     `json:"cancelId"`
}

func (o dialogOptions) has(property string) bool { return slices.Contains(o.Properties, property) }

func (o dialogOptions) filters() []mygo.FileFilter {
	var filters []mygo.FileFilter
	for _, filter := range o.Filters {
		filters = append(filters, mygo.FileFilter{Name: filter.Name, Extensions: filter.Extensions})
	}
	return filters
}

// windowRequest 执行适配器转来的窗口请求。系统面板会阻塞到用户选择，不占用界面线程。
func (d *desktop) windowRequest(action string, body json.RawMessage, done func(result any, err error)) {
	var target struct{ URL, Path, Theme string }
	var options dialogOptions
	if err := errors.Join(json.Unmarshal(body, &target), json.Unmarshal(body, &options)); err != nil {
		done(nil, err)
		return
	}
	switch action {
	case "dialog.open", "dialog.save", "dialog.message":
		parent := d.dialogParent()
		go func() {
			result, err := showDialog(action, parent, options)
			d.queue.Post(func() { done(result, err) })
		}()
	case "window.hide":
		if d.window != nil && !d.window.IsDestroyed() {
			d.captureHidden = true
			d.window.Hide()
		}
		if d.settingsOpen() && d.settingsWindow.IsVisible() {
			d.captureHidden, d.settingsHidden = true, true
			d.settingsWindow.Hide()
		}
		done(nil, nil)
	case "window.show":
		d.show()
		done(nil, nil)
	case "window.capture":
		d.store.SaveWindowCapture(body, done)
	case "shell.external":
		done(nil, mygo.Shell.OpenExternal(target.URL))
	case "shell.path":
		failure := ""
		if err := mygo.Shell.OpenPath(target.Path); err != nil {
			failure = err.Error()
		}
		done(failure, nil)
	case "shell.reveal":
		done(nil, mygo.Shell.RevealItem(filepath.FromSlash(target.Path)))
	case "theme":
		mygo.Theme.SetSource(mygo.ThemeSource(target.Theme))
		done(nil, nil)
	default:
		done(nil, fmt.Errorf("不支持的窗口请求：%s", action))
	}
}

func showDialog(action string, parent *mygo.Window, options dialogOptions) (any, error) {
	type answer map[string]any
	switch action {
	case "dialog.open":
		paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{
			Parent: parent, Title: options.Title, Message: options.Message, ButtonLabel: options.ButtonLabel, DefaultPath: options.DefaultPath, Filters: options.filters(),
			Directory: options.has("openDirectory"), Multiple: options.has("multiSelections"), CreateDirectories: options.has("createDirectory"), ShowHiddenFiles: options.has("showHiddenFiles"),
		})
		if err != nil && !errors.Is(err, mygo.ErrCanceled) {
			return nil, err
		}
		return answer{"canceled": len(paths) == 0, "filePaths": append([]string{}, paths...)}, nil
	case "dialog.save":
		path, err := mygo.Dialog.Save(mygo.SaveDialogOptions{
			Parent: parent, Title: options.Title, Message: options.Message, ButtonLabel: options.ButtonLabel, DefaultPath: options.DefaultPath, Filters: options.filters(),
			CreateDirectories: options.has("createDirectory"), ShowHiddenFiles: options.has("showHiddenFiles"),
		})
		if err != nil && !errors.Is(err, mygo.ErrCanceled) {
			return nil, err
		}
		return answer{"canceled": path == "", "filePath": path}, nil
	}
	// 没有给出取消按钮时，关闭对话框不能被当成同意。
	cancel := -1
	if options.CancelButton != nil {
		cancel = *options.CancelButton
	}
	result, err := mygo.Dialog.Message(mygo.MessageOptions{
		Parent: parent, Type: mygo.MessageType(options.Type), Title: options.Title, Message: options.Message, Detail: options.Detail,
		Buttons: options.Buttons, DefaultButton: options.DefaultButton, CancelButton: cancel,
	})
	if err != nil {
		return nil, err
	}
	return answer{"response": result.Button}, nil
}
