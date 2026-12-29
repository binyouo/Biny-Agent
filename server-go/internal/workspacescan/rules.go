package workspacescan

import "strings"

var protectedCredentialDirectories = map[string]struct{}{
	".biny":   {},
	".agent":  {},
	".ssh":    {},
	".aws":    {},
	".azure":  {},
	".direnv": {},
	".gnupg":  {},
}

var protectedCredentialFiles = map[string]struct{}{
	".env":             {},
	"config.json":      {},
	".envrc":           {},
	".git-credentials": {},
	".npmrc":           {},
	".pypirc":          {},
	".netrc":           {},
}

// splitPathSegments splits on both '/' and '\\' and drops empty segments.
func splitPathSegments(relativePath string) []string {
	segments := make([]string, 0, 4)
	start := 0
	for i := 0; i <= len(relativePath); i++ {
		if i == len(relativePath) || relativePath[i] == '/' || relativePath[i] == '\\' {
			if i > start {
				segments = append(segments, relativePath[start:i])
			}
			start = i + 1
		}
	}
	return segments
}

func isProtectedCredentialPath(relativePath string) bool {
	segments := splitPathSegments(relativePath)
	if len(segments) == 0 {
		return false
	}
	for _, segment := range segments {
		if _, protected := protectedCredentialDirectories[segment]; protected {
			return true
		}
	}
	last := segments[len(segments)-1]
	if _, protected := protectedCredentialFiles[last]; protected {
		return true
	}
	return strings.HasPrefix(last, ".env.") || strings.HasPrefix(last, "config.json.")
}

func isIgnoredPath(relativePath string, ignore map[string]struct{}) bool {
	if isProtectedCredentialPath(relativePath) {
		return true
	}
	if len(ignore) == 0 {
		return false
	}
	for _, segment := range splitPathSegments(relativePath) {
		if _, ignored := ignore[segment]; ignored {
			return true
		}
	}
	return false
}

func buildIgnoreSet(ignore []string) map[string]struct{} {
	if len(ignore) == 0 {
		return nil
	}
	set := make(map[string]struct{}, len(ignore))
	for _, item := range ignore {
		if item == "" || strings.ContainsAny(item, "/\\") {
			continue
		}
		set[item] = struct{}{}
	}
	return set
}
