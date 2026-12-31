//go:build !linux && !darwin

package readpage

import (
	"os"

	"github.com/binyouo/Biny-Agent/server-go/internal/protocol"
)

const platformSupported = false

func openRegular(string) (*os.File, error) {
	return nil, protocol.NewError(CodeUnsupportedPlatform, "read.page is not supported on this platform")
}
