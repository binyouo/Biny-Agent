//go:build !linux && !darwin

package readpage

func makeFIFO(string) error {
	return errFIFOUnsupported
}
