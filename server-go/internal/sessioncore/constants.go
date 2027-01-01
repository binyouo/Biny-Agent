package sessioncore

const (
	// MaxSessionEventLineBytes mirrors maxSessionEventLineBytes in limits.ts.
	MaxSessionEventLineBytes = 16*1024*1024 - 1

	// MaxLineNestingDepth keeps every accepted line within encoding/json's
	// 10000-level limit while leaving room for the result wrapper.
	MaxLineNestingDepth = 10000 - 4
)
