//go:build !linux && !darwin

package readpage

import "os"

// openRegular refuses platforms outside linux/darwin. TypeScript does not send
// read.page on Windows; this package returns a refusal there.
func openRegular(string) (*os.File, error) {
	return nil, newError(KindUnsupportedPlatform, "read.page is not supported on this platform")
}
