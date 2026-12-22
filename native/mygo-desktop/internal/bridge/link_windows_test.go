package bridge

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/Microsoft/go-winio"
)

// 测试程序以子进程身份再次运行自己，充当适配器。
func TestMain(m *testing.M) {
	switch os.Getenv("BINY_TEST_ADAPTER") {
	case "serve":
		serveAdapter()
	case "crash":
		fmt.Fprintln(os.Stderr, "数据目录不可用")
		os.Exit(1)
	}
	os.Exit(m.Run())
}

func serveAdapter() {
	fmt.Println("noisy stdout")
	conn, err := winio.DialPipeContext(context.Background(), os.Getenv("BINY_BRIDGE_PIPE"))
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	for {
		body, err := ReadFrame(conn)
		if err == io.EOF {
			os.Exit(0)
		}
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		var req struct {
			ID     uint64          `json:"id"`
			Params json.RawMessage `json:"params"`
		}
		_ = json.Unmarshal(body, &req)
		frame, _ := encodeFrame(map[string]any{"type": "response", "id": req.ID, "result": req.Params})
		if _, err := conn.Write(frame); err != nil {
			os.Exit(1)
		}
	}
}

func adapter(t *testing.T, mode string) Command {
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	return Command{Node: executable, Entry: "-test.run=^$", Env: append(os.Environ(), "BINY_TEST_ADAPTER="+mode)}
}

func TestPipeCarriesFramesBothWays(t *testing.T) {
	phases := make(chan Phase, 32)
	s := NewSupervisor(adapter(t, "serve"), func(p Phase, err error) { phases <- p }, func(json.RawMessage) {})
	s.Start()
	for ready := false; !ready; {
		select {
		case p := <-phases:
			ready = p == Ready
		case <-time.After(15 * time.Second):
			t.Fatal("没有连上适配器")
		}
	}
	// 大于管道缓冲区的正文，收发会同时进行。
	text, got := strings.Repeat("你好", 200_000), ""
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	if err := s.Call(ctx, "echo", text, &got); err != nil || got != text {
		t.Fatalf("回显不一致：%v，%d 字节", err, len(got))
	}
	started := time.Now()
	s.Stop()
	if time.Since(started) > stopTimeout {
		t.Fatal("关闭管道后适配器没有自行退出")
	}
}

func TestAdapterExitingBeforeConnectingReportsWhy(t *testing.T) {
	failures := make(chan error, 32)
	s := NewSupervisor(adapter(t, "crash"), func(p Phase, err error) {
		if err != nil {
			failures <- err
		}
	}, func(json.RawMessage) {})
	s.Start()
	defer s.Stop()
	select {
	case err := <-failures:
		if err.Error() != "数据目录不可用" {
			t.Fatal(err)
		}
	case <-time.After(15 * time.Second):
		t.Fatal("进程退出后仍在等待连接")
	}
}
