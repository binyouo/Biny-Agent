package main

import "context"

// failedBackend 在应用包不完整时代替适配器，让界面仍能打开并说明原因。
type failedBackend struct{ err error }

func (b failedBackend) Call(context.Context, string, any, any) error { return b.err }
func (b failedBackend) Retry()                                       {}
