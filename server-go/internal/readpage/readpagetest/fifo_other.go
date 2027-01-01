//go:build !linux && !darwin

package readpagetest

import "fmt"

func makeFIFO(string) error {
	return fmt.Errorf("fifo is unsupported on this platform")
}
