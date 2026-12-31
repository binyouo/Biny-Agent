// Command biny-server speaks protocol v1 over stdin/stdout.
package main

import (
	"context"
	"flag"
	"fmt"
	"os"

	"github.com/binyouo/Biny-Agent/server-go/internal/server"
)

// version is injected with -ldflags "-X main.version=...".
var version = "dev"

func main() {
	enableDebugMethods := flag.Bool("enable-debug-methods", false, "register test-only methods such as debug.sleep")
	flag.Parse()

	srv, err := server.New(server.Options{
		In:                 os.Stdin,
		Out:                os.Stdout,
		Err:                os.Stderr,
		Version:            version,
		EnableDebugMethods: *enableDebugMethods,
	})
	if err != nil {
		fmt.Fprintf(os.Stderr, "biny-server: %v\n", err)
		os.Exit(1)
	}
	if err := srv.Serve(context.Background()); err != nil {
		fmt.Fprintf(os.Stderr, "biny-server: %v\n", err)
		os.Exit(1)
	}
}
