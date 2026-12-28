//go:build !darwin

package webinput

func Send(uintptr, Event) error { return ErrUnsupported }
