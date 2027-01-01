//go:build !linux && !darwin

package filebind

import "os"

const PlatformSupported = false

func OpenRegular(string) (*os.File, error) {
	return nil, os.ErrPermission
}
