//go:build !linux && !darwin

package sessionsummary

import "fmt"

func makeFIFO(string) error {
	return fmt.Errorf("FIFO is not supported on this platform")
}

func currentUserIsRoot() bool {
	return false
}
