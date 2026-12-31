// testhost 代替界面进程，让 TypeScript 测试使用真实的系统网页引擎。由 tests/fixtures/mygo-bridge-client.mjs 编译和启动。
// 标准输入每行一个请求，标准输出每行一个结果或事件，标准输入关闭后退出。
package main

import (
	"bufio"
	"encoding/json"
	"log"
	"os"

	"github.com/egoist/mygo"
	_ "github.com/egoist/mygo/native"

	"github.com/binyouo/Biny-Agent/native/mygo-desktop/internal/webhost"
)

type message struct {
	ID      string         `json:"id,omitempty"`
	Result  any            `json:"result"`
	Error   string         `json:"error,omitempty"`
	Name    string         `json:"name,omitempty"`
	Payload map[string]any `json:"payload,omitempty"`
}

func main() {
	output := make(chan message, 4096)
	go func() {
		encoder := json.NewEncoder(os.Stdout)
		for m := range output {
			if encoder.Encode(m) != nil {
				os.Exit(1)
			}
		}
	}()
	host := webhost.New(func(name string, payload map[string]any) { output <- message{Name: name, Payload: payload} })
	mygo.App.OnWindowAllClosed(func() {})
	mygo.App.WhenReady(func() {
		go func() {
			input := bufio.NewReader(os.Stdin)
			for {
				line, err := input.ReadBytes('\n')
				if err != nil {
					os.Exit(0)
				}
				var request struct {
					ID     string
					Params json.RawMessage
				}
				var op struct{ Op string }
				if json.Unmarshal(line, &request) != nil || json.Unmarshal(request.Params, &op) != nil {
					continue
				}
				mygo.RunOnMain(func() {
					host.Call(op.Op, request.Params, func(result any, err error) {
						reply := message{ID: request.ID, Result: result}
						if err != nil {
							reply.Error = err.Error()
						}
						output <- reply
					})
				})
			}
		}()
	})
	if err := mygo.App.Run(); err != nil {
		log.Fatal(err)
	}
}
