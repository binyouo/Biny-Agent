//go:build darwin || linux

package workspacescan

import (
	"fmt"
	"syscall"
)

// snapshotFile opens path and checks that the descriptor and the path name the
// same regular file. Parent directories are checked by the caller.
// O_NONBLOCK keeps a file swapped for a named pipe from blocking the open.
func snapshotFile(path string) (string, bool) {
	var fd int
	var err error
	for {
		fd, err = syscall.Open(path, syscall.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK|syscall.O_CLOEXEC, 0)
		if err != syscall.EINTR {
			break
		}
	}
	if err != nil {
		return "", false
	}
	defer syscall.Close(fd)
	var opened, named syscall.Stat_t
	if syscall.Fstat(fd, &opened) != nil || syscall.Lstat(path, &named) != nil {
		return "", false
	}
	if opened.Mode&syscall.S_IFMT != syscall.S_IFREG || opened.Dev != named.Dev || opened.Ino != named.Ino {
		return "", false
	}
	modified, changed := statTimes(&opened)
	// Node reports every field as a signed 64-bit integer.
	return fmt.Sprintf("%d:%d:%d:%d:%d:%d:%d", int64(opened.Dev), int64(opened.Ino), opened.Size, opened.Mode, opened.Nlink, modified, changed), true
}
