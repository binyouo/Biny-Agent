//go:build linux

package readpage

import (
	"context"
	"os"
	"testing"
)

// TestLinuxProcAndSysRefused checks real files whose fstat size disagrees with
// their readable content. Only refusal is asserted; the reason code is logged.
func TestLinuxProcAndSysRefused(t *testing.T) {
	candidates := []string{
		"/proc/version",
		"/proc/meminfo",
		"/proc/cpuinfo",
		"/sys/kernel/uevent_seqnum",
		"/sys/devices/system/cpu/online",
	}
	checked := 0
	for _, path := range candidates {
		info, err := os.Stat(path)
		if err != nil {
			t.Logf("skip %s: %v", path, err)
			continue
		}
		if !info.Mode().IsRegular() {
			t.Logf("skip %s: not a regular file (%v)", path, info.Mode())
			continue
		}
		checked++
		result, err := ReadPage(context.Background(), Request{Path: path, StartLine: 1, LineCount: 2000})
		if err == nil {
			t.Fatalf("%s was accepted: %+v", path, result)
		}
		t.Logf("%s refused with %q: %v", path, codeOf(err), err)
	}
	if checked == 0 {
		t.Skip("no /proc or /sys candidate exists")
	}
}
