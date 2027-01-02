// Package filebind holds the file opening, snapshot, and canonical path
// primitives shared by read.page and session.summary.
package filebind

// Snapshot mirrors the stat fields compared before and after reading a file
// (safeFileIo.ts:686-696). Times are nanoseconds.
type Snapshot struct {
	Dev        uint64
	Ino        uint64
	Size       int64
	Mode       uint32
	Links      uint64
	ModifiedAt int64
	ChangedAt  int64
}

// SameSnapshot reports whether two snapshots match in all seven fields.
func SameSnapshot(left, right Snapshot) bool {
	return left.Dev == right.Dev &&
		left.Ino == right.Ino &&
		left.Size == right.Size &&
		left.Mode == right.Mode &&
		left.Links == right.Links &&
		left.ModifiedAt == right.ModifiedAt &&
		left.ChangedAt == right.ChangedAt
}
