import Foundation

/// 引用随消息文字一起发给电脑：原文逐行加「> 」放在最前面，空一行后接正文。
/// 手机上把它拆开显示成单独的引用条，不让用户在输入框里看到这些符号。
enum MessageQuote {
    static func join(_ quote: String?, _ body: String) -> String {
        guard let quote, !quote.isEmpty else { return body }
        let lines = quote.split(separator: "\n", omittingEmptySubsequences: false).map { "> \($0)" }.joined(separator: "\n")
        return body.isEmpty ? lines : "\(lines)\n\n\(body)"
    }

    /// 只认开头连续的引用行；没有时整段都是正文。
    static func split(_ text: String) -> (quote: String?, body: String) {
        let lines = text.split(separator: "\n", omittingEmptySubsequences: false)
        let quoted = lines.prefix { $0.hasPrefix(">") }
        guard !quoted.isEmpty else { return (nil, text) }
        let quote = quoted.map { $0.dropFirst($0.hasPrefix("> ") ? 2 : 1) }.joined(separator: "\n")
        let body = lines.dropFirst(quoted.count).drop { $0.allSatisfy(\.isWhitespace) }.joined(separator: "\n")
        return (quote, body)
    }
}

/// 一组工具调用的一句话摘要：说做了什么，而不是用了几个工具。
enum ToolSummary {
    static func text(_ tools: [TimelineTool]) -> String {
        let files = Set(tools.filter { $0.diff?.isEmpty == false }.map { $0.path ?? $0.id }).count
        let commands = tools.filter { $0.command != nil }.count
        let others = tools.filter { $0.command == nil && $0.diff?.isEmpty != false }.count
        var parts: [String] = []
        if files > 0 { parts.append("改了 \(files) 个文件") }
        if commands > 0 { parts.append("运行了 \(commands) 条命令") }
        if others > 0 { parts.append(parts.isEmpty ? "使用了 \(others) 个工具" : "另用了 \(others) 个工具") }
        return parts.isEmpty ? "思考过程" : parts.joined(separator: "，")
    }
}
