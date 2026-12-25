// A skill drawn from a reply (metadata.extractedSkill), as the desktop
// shows it under the message (desktop-native messages_tool_skill.go): one
// saved, or — with skillExtraction.autoSave off — suggested, to create or
// dismiss from here (POST /api/skill-suggestions/:id). With no tool model
// set the reply says the check was skipped (metadata.skillExtractionNoToolModel).
// The phone showed none of it (Discord: Taichi94).

import SwiftUI

struct ExtractedSkill: Equatable, Sendable {
    let name: String
    let description: String
    let updated: Bool
    let suggested: Bool
    let dismissed: Bool
    let content: String

    init?(_ json: JSONValue?) {
        guard let j = json, let name = j["name"]?.string?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty else { return nil }
        self.name = name
        description = j["description"]?.string?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        updated = j["action"]?.string == "updated"
        suggested = j["suggested"]?.bool ?? false
        dismissed = j["dismissed"]?.bool ?? false
        content = j["content"]?.string ?? ""
    }

    /// What a message shows: its skill, unless it was dismissed.
    static func of(_ message: ChatMessage) -> ExtractedSkill? {
        guard let s = ExtractedSkill(message.metadata.raw["extractedSkill"]), !s.dismissed else { return nil }
        return s
    }

    static func noToolModel(_ message: ChatMessage) -> Bool {
        message.metadata.raw["skillExtractionNoToolModel"]?.bool ?? false
    }
}

struct SkillExtractionCard: View {
    let message: ChatMessage
    @Environment(ThreadModel.self) private var thread: ThreadModel?
    @State private var busy = false
    @State private var closed = false
    @State private var preview = false
    @State private var failure: String?

    var body: some View {
        if closed {
            EmptyView()
        } else if let skill = ExtractedSkill.of(message) {
            card(skill)
        } else if ExtractedSkill.noToolModel(message) {
            noToolModel
        }
    }

    private func card(_ skill: ExtractedSkill) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Image(systemName: skill.suggested ? "wand.and.stars" : "checkmark.circle")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                Text(skill.suggested ? "Suggested Skill" : "Skill Extracted")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                Spacer(minLength: 0)
                if !skill.suggested {
                    closeButton { closed = true }
                }
            }
            HStack(spacing: 6) {
                Text(skill.name)
                    .font(.subheadline.weight(.semibold))
                    .lineLimit(1)
                if skill.updated {
                    Text("Updated")
                        .font(.caption2.weight(.medium))
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 5)
                        .padding(.vertical, 1)
                        .background(Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 4, style: .continuous))
                }
            }
            if !skill.description.isEmpty {
                Text(skill.description)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .lineLimit(3)
            }
            if skill.suggested {
                if preview, !skill.content.isEmpty {
                    ScrollView {
                        Text(skill.content)
                            .font(.caption.monospaced())
                            .textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(8)
                    }
                    .frame(maxHeight: 220)
                    .background(Color.primary.opacity(0.04), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                }
                if let failure {
                    Text(failure).font(.caption).foregroundStyle(Theme.Text.destructive)
                }
                HStack(spacing: 14) {
                    Button {
                        answer(accept: true)
                    } label: {
                        Text(skill.updated ? "Update Skill" : "Create Skill")
                            .font(.footnote.weight(.semibold))
                            .padding(.horizontal, 12)
                            .padding(.vertical, 6)
                            .foregroundStyle(Color(uiColor: .systemBackground))
                            .background(Color.primary, in: Capsule())
                    }
                    .buttonStyle(.pressable)
                    .disabled(busy)
                    .opacity(busy ? 0.6 : 1)
                    .accessibilityIdentifier("skillSuggestionCreate")
                    if !skill.content.isEmpty {
                        Button(preview ? "Hide" : "Preview") { preview.toggle() }
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                    Button("Dismiss") { answer(accept: false) }
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .disabled(busy)
                        .accessibilityIdentifier("skillSuggestionDismiss")
                }
                .padding(.top, 2)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .frame(maxWidth: 520, alignment: .leading)
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Color.primary.opacity(0.1), lineWidth: 0.5))
        .accessibilityIdentifier("skillExtractionCard")
    }

    private var noToolModel: some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: "wand.and.stars")
                .font(.footnote)
                .foregroundStyle(.secondary)
            Text("No tool model is set, so this conversation wasn't checked for a reusable skill. Set one on the computer in Settings → General → Tool Model.")
                .font(.footnote)
                .foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
            closeButton { closed = true }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .frame(maxWidth: 520, alignment: .leading)
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Color.primary.opacity(0.1), lineWidth: 0.5))
    }

    private func closeButton(_ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: "xmark")
                .font(.caption2.weight(.semibold))
                .foregroundStyle(.tertiary)
                .frame(width: 24, height: 24)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Dismiss")
    }

    private func answer(accept: Bool) {
        guard !busy, let thread else { return }
        busy = true
        failure = nil
        Task {
            let error = await thread.answerSkillSuggestion(message.id, accept: accept)
            busy = false
            if let error {
                failure = error
                Haptics.notify(.error)
            } else {
                Haptics.notify(.success)
                if !accept { closed = true }
            }
        }
    }
}
