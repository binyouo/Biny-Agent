package workspacescan

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"unicode/utf8"

	"github.com/binyouo/Biny-Agent/server-go/internal/protocol"
)

type walkItem struct {
	name   string
	isDir  bool
	isFile bool
	rel    string
	key    []uint16
}

type walker struct {
	ctx         context.Context
	req         Request
	glob        *Glob
	ignore      map[string]struct{}
	hasCursor   bool
	cursor      string
	cursorUnits []uint16
	files       []string
	skipped     []string
	readDir     func(string) ([]os.DirEntry, error)
}

// Scan walks req.Root and returns workspace-relative files and skipped directories.
func Scan(ctx context.Context, req Request) (Result, error) {
	return scanWithReader(ctx, req, readDirEntries)
}

func scanWithReader(ctx context.Context, req Request, readDir func(string) ([]os.DirEntry, error)) (Result, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	glob := req.compiledGlob
	if req.Glob != nil && glob == nil {
		compiled, err := CompileGlob(*req.Glob, req.GlobIgnoreCase)
		if err != nil {
			return Result{}, protocol.NewError(protocol.CodeUnsupportedGlob, fmt.Sprintf("unsupported glob: %v", err))
		}
		glob = compiled
	}
	if err := ctx.Err(); err != nil {
		return Result{}, err
	}

	w := &walker{
		ctx:     ctx,
		req:     req,
		glob:    glob,
		ignore:  buildIgnoreSet(req.Ignore),
		files:   make([]string, 0),
		readDir: readDir,
	}
	if req.Cursor != nil {
		w.hasCursor = true
		w.cursor = *req.Cursor
		w.cursorUnits = utf16Units(*req.Cursor)
	}
	if err := w.walk(req.Root, ""); err != nil {
		return Result{}, err
	}
	return Result{
		Files:              w.files,
		SkippedDirectories: append(make([]string, 0, len(w.skipped)), w.skipped...),
	}, nil
}

func (w *walker) walk(dirPath, relativeDir string) error {
	if err := w.ctx.Err(); err != nil {
		return err
	}
	if int64(len(w.files)) >= w.req.Limit {
		return nil
	}
	entries, err := w.readDir(dirPath)
	if err != nil {
		w.skipped = append(w.skipped, displayDirectory(relativeDir))
		return nil
	}

	// Any non-UTF-8 name in a directory we actually read rejects the request,
	// regardless of whether that entry would be ignored.
	for _, entry := range entries {
		if !utf8.ValidString(entry.Name()) {
			return protocol.NewError(
				protocol.CodeUnsupportedFilenameEncoding,
				fmt.Sprintf("directory %q contains a filename that is not valid UTF-8", displayDirectory(relativeDir)),
			)
		}
	}

	items := make([]walkItem, 0, len(entries))
	for _, entry := range entries {
		name := entry.Name()
		relativePath := name
		if relativeDir != "" {
			relativePath = relativeDir + "/" + name
		}
		isDir := entry.IsDir()
		keyName := name
		if isDir {
			keyName += "/"
		}
		items = append(items, walkItem{
			name:   name,
			isDir:  isDir,
			isFile: entry.Type().IsRegular(),
			rel:    relativePath,
			key:    utf16Units(keyName),
		})
	}
	sort.Slice(items, func(i, j int) bool {
		return compareUnits(items[i].key, items[j].key) < 0
	})

	for _, item := range items {
		if err := w.ctx.Err(); err != nil {
			return err
		}
		if int64(len(w.files)) >= w.req.Limit {
			return nil
		}
		if isIgnoredPath(item.rel, w.ignore) {
			continue
		}
		if item.isDir {
			if !w.directoryInScope(item.rel) {
				continue
			}
			if err := w.walk(filepath.Join(dirPath, item.name), item.rel); err != nil {
				return err
			}
			if int64(len(w.files)) >= w.req.Limit {
				return nil
			}
			continue
		}
		if !item.isFile {
			continue
		}
		if !w.fileInScope(item.rel) {
			continue
		}
		w.files = append(w.files, item.rel)
	}
	return nil
}

func readDirEntries(dirPath string) ([]os.DirEntry, error) {
	file, err := os.Open(dirPath)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	entries, err := file.ReadDir(-1)
	if err != nil {
		// ReadDir may return partial entries together with an error; treat the
		// whole directory as failed and discard the partial result.
		return nil, err
	}
	return entries, nil
}

func displayDirectory(relativeDir string) string {
	if relativeDir == "" {
		return "."
	}
	return relativeDir
}

func isUnderRoot(relativePath, relativeRoot string) bool {
	return relativeRoot == "." || relativePath == relativeRoot || strings.HasPrefix(relativePath, relativeRoot+"/")
}

func (w *walker) directoryInScope(relativePath string) bool {
	relativeRoot := w.req.RelativeRoot
	if !isUnderRoot(relativePath, relativeRoot) && !isUnderRoot(relativeRoot, relativePath) {
		return false
	}
	if !w.hasCursor {
		return true
	}
	prefix := relativePath + "/"
	if strings.HasPrefix(w.cursor, prefix) {
		return true
	}
	return compareUnits(utf16Units(prefix), w.cursorUnits) >= 0
}

func (w *walker) fileInScope(relativePath string) bool {
	if !isUnderRoot(relativePath, w.req.RelativeRoot) {
		return false
	}
	if w.glob != nil && !w.glob.Match(relativePath) {
		return false
	}
	if w.hasCursor && compareUnits(utf16Units(relativePath), w.cursorUnits) <= 0 {
		return false
	}
	return true
}

func utf16Units(s string) []uint16 {
	units := make([]uint16, 0, len(s))
	for _, r := range s {
		if r <= 0xFFFF {
			units = append(units, uint16(r))
			continue
		}
		r -= 0x10000
		units = append(units, uint16(0xD800+(r>>10)), uint16(0xDC00+(r&0x3FF)))
	}
	return units
}

func compareUnits(left, right []uint16) int {
	n := len(left)
	if len(right) < n {
		n = len(right)
	}
	for i := 0; i < n; i++ {
		if left[i] < right[i] {
			return -1
		}
		if left[i] > right[i] {
			return 1
		}
	}
	if len(left) < len(right) {
		return -1
	}
	if len(left) > len(right) {
		return 1
	}
	return 0
}
