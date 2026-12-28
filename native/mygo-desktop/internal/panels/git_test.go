package panels

import (
	"errors"
	"testing"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/desk"
)

func TestGitCommitFlow(t *testing.T) {
	r := newRig(t, 1440, 900)
	status := gitStatus{Branch: "main", Revision: "rev1", Files: []gitFile{{Path: "a.go", Status: "M"}, {Path: "b.go", Status: "??"}, {Path: "conflict.go", Status: "UU"}}}
	r.backend.results["projectGitStatus"] = answer(func([]any) (any, error) { return status, nil })
	r.backend.results["listProjectBranches"] = []gitBranch{{Name: "main", Current: true}, {Name: "feature"}}
	r.backend.results["commitProjectFiles"] = answer(func(args []any) (any, error) {
		status = gitStatus{Branch: "main", Revision: "rev2", Files: []gitFile{{Path: "b.go", Status: "??"}, {Path: "conflict.go", Status: "UU"}}}
		return status, nil
	})
	r.backend.results["projectGitRemote"] = answer(func(args []any) (any, error) { return status, nil })
	r.backend.results["switchProjectBranch"] = answer(func(args []any) (any, error) {
		status.Branch = "feature"
		return status, nil
	})
	r.backend.results["createProjectBranch"] = answer(func(args []any) (any, error) {
		status.Branch = "topic"
		return status, nil
	})
	r.open(Commit)
	r.want("当前分支 main", "变更（3）", "a.go", "b.go", "conflict.go")
	if got := r.panels.gitCount.Peek(); got != 3 {
		t.Fatalf("变更数 %d", got)
	}
	r.click("选择 a.go")
	r.focus("提交说明")
	r.Type("修复问题")
	r.settle()
	r.click("提交 1 个文件")
	args := r.count("commitProjectFiles", 1).Args
	if len(args) != 2 || args[0] != "p1" {
		t.Fatal(args)
	}
	input := args[1].(map[string]any)
	if input["message"] != "修复问题" || input["revision"] != "rev1" {
		t.Fatal(input)
	}
	if paths, _ := input["paths"].([]any); len(paths) != 1 || paths[0] != "a.go" {
		t.Fatal(input)
	}
	r.want("所选文件已提交", "变更（2）")
	if got := r.panels.gitCount.Peek(); got != 2 {
		t.Fatalf("提交后变更数 %d", got)
	}
	r.wantNo("a.go")
	r.click("拉取（仅快进）")
	if args := r.count("projectGitRemote", 1).Args; len(args) != 2 || args[1] != "pull" {
		t.Fatal(args)
	}
	r.click("推送")
	if args := r.count("projectGitRemote", 2).Args; len(args) != 2 || args[1] != "push" {
		t.Fatal(args)
	}
	r.click("当前分支 main")
	r.want("feature")
	r.click("feature")
	r.want("当前分支 feature", "已切换到分支 feature")
	if args := r.count("switchProjectBranch", 1).Args; len(args) != 2 || args[1] != "feature" {
		t.Fatal(args)
	}
	r.click("当前分支 feature")
	r.focus("搜索或新建分支")
	r.Type("topic")
	r.settle()
	r.click("创建并检出分支")
	r.want("当前分支 topic", "已创建并检出分支 topic")
	if args := r.count("createProjectBranch", 1).Args; len(args) != 2 || args[1] != "topic" {
		t.Fatal(args)
	}
	r.clean()
}

func TestGitInitializeRepository(t *testing.T) {
	r := newRig(t, 1440, 900)
	r.backend.results["projectGitStatus"] = answer(func([]any) (any, error) {
		return nil, errors.New("当前项目不是 Git 仓库")
	})
	r.backend.results["initializeProjectGit"] = gitStatus{Branch: "main", Revision: "rev0", Files: []gitFile{{Path: "README.md", Status: "??"}}}
	r.backend.results["listProjectBranches"] = []gitBranch{{Name: "main", Current: true}}
	r.open(Commit)
	r.want("不是 Git 仓库")
	r.click("初始化仓库")
	r.want("当前分支 main", "README.md")
	r.count("initializeProjectGit", 1)
	r.clean()
}

func TestGitRefreshDropsConflictedSelection(t *testing.T) {
	r := newRig(t, 1440, 900)
	c := r.panels.scope.Peek().commit
	c.adopt(gitStatus{Files: []gitFile{{Path: "a", Status: " M"}, {Path: "b", Status: "??"}}})
	c.toggleAll()
	c.adopt(gitStatus{Files: []gitFile{{Path: "a", Status: "UU"}, {Path: "b", Status: "??"}}})
	if c.selected.PeekLen() != 1 || c.selected.PeekHas("a") {
		t.Fatal("冲突文件仍在提交列表中")
	}
}

func TestGitLateCommitDoesNotAffectOtherProject(t *testing.T) {
	r := newRig(t, 1440, 900)
	r.backend.results["projectGitStatus"] = gitStatus{Files: []gitFile{{Path: "a", Status: " M"}}}
	r.backend.hold["commitProjectFiles"] = true
	r.open(Commit)
	c := r.panels.scope.Peek().commit
	c.toggleAll()
	c.message.Set("save")
	c.run("commit", "")
	r.settle()
	r.project.Set(desk.Project{ID: "p2", Name: "other"})
	r.settle()
	r.count("commitProjectFiles", 1).reply <- response{value: gitStatus{Files: []gitFile{{Path: "other", Status: "??"}}}}
	r.settle()
	if r.panels.gitCount.Peek() != 0 {
		t.Fatal("迟到的提交结果覆盖了另一项目的变更数")
	}
}

// 提交失败时文件可能已经被钩子改过，状态要重读，失败原因仍然留着。
func TestFailedCommitReloadsStatus(t *testing.T) {
	r := newRig(t, 1440, 900)
	files := []gitFile{{Path: "a.go", Status: " M"}}
	r.backend.results["projectGitStatus"] = answer(func([]any) (any, error) {
		return gitStatus{Branch: "main", Revision: "r", Files: files}, nil
	})
	r.backend.results["commitProjectFiles"] = answer(func([]any) (any, error) {
		files = append(files, gitFile{Path: "formatted.go", Status: " M"})
		return nil, errors.New("提交前检查没有通过")
	})
	r.open(Commit)
	r.click("选择 a.go")
	r.focus("提交说明")
	r.Type("修复")
	r.settle()
	r.click("提交 1 个文件")
	r.want("提交前检查没有通过", "变更（2）", "formatted.go")
	r.clean()
}
