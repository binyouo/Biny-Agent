package sessionsummary

import (
	"regexp"
	"strings"

	"github.com/binyouo/Biny-Agent/server-go/internal/sessioncore"
)

const (
	verifierAttemptMarker   = "\n\nThis is a verifier-driven task."
	continuationPrefix      = "Continue the same project-level task autonomously."
	originalObjectivePrefix = "\n\nOriginal objective: "
	previousFeedbackPrefix  = "\n\nPrevious attempt feedback:"
	skillWrapperEnd         = "</skill>"
)

var skillWrapperPattern = regexp.MustCompile(`^<skill\b[^>]*\bname="([^"]+)"[^>]*>`)

// PublicUserMessage mirrors publicUserMessage in src/session/publicMessage.ts.
func PublicUserMessage(content string) string {
	skillMatch := skillWrapperPattern.FindStringSubmatchIndex(content)
	if skillMatch != nil && skillMatch[2] >= 0 && skillMatch[3] > skillMatch[2] {
		name := content[skillMatch[2]:skillMatch[3]]
		matchEnd := skillMatch[1]
		wrapperEnd := strings.Index(content[matchEnd:], skillWrapperEnd)
		task := ""
		if wrapperEnd >= 0 {
			task = sessioncore.TrimJS(content[matchEnd+wrapperEnd+len(skillWrapperEnd):])
		}
		if task != "" {
			return "Skill: " + name + "\n\n" + task
		}
		return "Skill: " + name
	}

	firstAttemptMarker := strings.Index(content, verifierAttemptMarker)
	if firstAttemptMarker > 0 {
		return strings.TrimRightFunc(content[:firstAttemptMarker], sessioncore.IsJSSpace)
	}
	if !strings.HasPrefix(content, continuationPrefix) {
		return content
	}

	objectiveStart := strings.Index(content, originalObjectivePrefix)
	if objectiveStart < 0 {
		return content
	}
	searchStart := objectiveStart + len(originalObjectivePrefix)
	feedbackStart := -1
	if index := strings.Index(content[searchStart:], previousFeedbackPrefix); index >= 0 {
		feedbackStart = searchStart + index
	}
	if feedbackStart < 0 || feedbackStart <= objectiveStart {
		return content
	}
	return sessioncore.TrimJS(content[objectiveStart+len(originalObjectivePrefix) : feedbackStart])
}
