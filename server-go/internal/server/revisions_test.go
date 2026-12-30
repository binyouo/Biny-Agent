package server

import (
	"context"
	"strings"
	"testing"

	"github.com/binyouo/Biny-Agent/server-go/internal/protocol"
)

func TestMethodTableRejectsMissingOrInvalidRevision(t *testing.T) {
	handler := func(context.Context, protocol.Request) (any, error) { return struct{}{}, nil }

	cases := []struct {
		name  string
		table []method
		want  string
	}{
		{
			name:  "business without revision",
			table: []method{businessMethod("test.missing", 0, handler)},
			want:  "positive revision",
		},
		{
			name:  "business with negative revision",
			table: []method{businessMethod("test.negative", -1, handler)},
			want:  "positive revision",
		},
		{
			name:  "builtin with revision",
			table: []method{{name: "test.builtin", handle: handler, revision: 2}},
			want:  "must not declare a revision",
		},
		{
			name: "duplicate method",
			table: []method{
				businessMethod("test.dup", 1, handler),
				businessMethod("test.dup", 1, handler),
			},
			want: "registered twice",
		},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			_, err := buildMethodTable(test.table)
			if err == nil {
				t.Fatal("expected error")
			}
			if !strings.Contains(err.Error(), test.want) {
				t.Fatalf("err = %v, want it to contain %q", err, test.want)
			}
		})
	}
}

func TestMethodTableAcceptsValidBusinessRevision(t *testing.T) {
	handler := func(context.Context, protocol.Request) (any, error) { return struct{}{}, nil }
	methods, err := buildMethodTable([]method{businessMethod("test.ok", 1, handler)})
	if err != nil {
		t.Fatal(err)
	}
	if methods["test.ok"].revision != 1 || !methods["test.ok"].business {
		t.Fatalf("method = %+v", methods["test.ok"])
	}
}
