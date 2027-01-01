单个会话文件到摘要（session-summary）契约样例

固定 src/session/events.ts 的 readSessionSummarySnapshot 里“读一份会话文件并算出摘要”这一段的行为，供 TypeScript 和 Go 两侧核对。
方法名 session.summary，修订号 1，开关 goBackend.modules.sessionSummary（默认关）。
摘要会写进 .summaries-v1.sqlite 和 .catalog 下的记录，关掉开关之后仍然会被读到，而且没有算法版本号。所以 Go 接受的每一个输入，
结果必须与 TypeScript 逐字节相同；做不到的输入类别 Go 必须整份拒绝，由 TypeScript 重算。Go 的拒绝只能比 TypeScript 更保守，
不能更宽。TypeScript 会报错的文件 Go 一律拒绝，报错文字只来自 TypeScript。Go 只读 params.path 这一个文件，不写任何东西，
不打开数据库。规则没有覆盖到的情形一律拒绝。

一、样例格式
  每个 *.json 是一个样例：{ "name", "file"?, "content"?, "variants"?, "params"?, "change"?, "requires"?, "expected"?, "turnStatus"?,
  "error"?, "goError"? }。
  content 是会话文件的字节，写法与 read-page 相同：若干段依次拼接，{ "text" } 按 UTF-8 编码，{ "base64" } 解码，
  { "repeat": 段, "count": n } 把里面那一段重复 n 次。没有 content 时文件是空的。
  variants 是 { "before", "after", "lines": [ { "line", "expected"?, "turnStatus"?, "error"?, "goError"? } ] }：lines 的每一项各是一份
  会话文件，字节是 before + line + LF + after。每一份都要单独核对。有 variants 时样例顶层的 expected 是共用的：某一项没有自己的
  expected、也没有 error 时，用顶层的。顶层不带 goError，各项的 goError 在它自己身上。
  目录：每个样例建在临时目录 base（规范路径）下：base/workspace 是工作区，base/agent 是全局目录，base/agent/sessions 下面有一个
  会话目录（TypeScript 用产品的命名规则，Go 的测试可以用任意名字），会话文件直接放在会话目录里，名字以 .jsonl 结尾。
  file.kind 是会话文件的形态，默认 regular：
    regular           普通文件；有 mode 时建好后 chmod 成这个值（十进制）。
    hard-link         base/target.jsonl 是普通文件，会话文件是它的硬链接。
    symlink           base/target.jsonl 是普通文件，会话文件是指向它的符号链接。
    fifo directory    命名管道、目录。    missing  不建。
    sessions-symlink  文件建好之后把会话目录改名，再在原处建一个指向它的符号链接。请求里是改名之前取得的身份。
  请求默认是 { "path": 会话文件, "size": 样例文件的字节数, "directories": 四个目录真实的路径和身份 }。样例的 params 覆盖其中的字段，键里的
  点表示下一层（"directories.sessions.ino"）；字符串里的 {base} 换成 base，{file} 换成会话文件的路径，{sessions} 换成会话目录。
  Go 的测试要保留 params 里字符串的原始 JSON 再替换：先解析成 Go 字符串会丢掉单独的代理项。
  change 是 { "afterLine", "action" }：第 afterLine 行（从 1 数）处理完之后、读下一块或做最后的核对之前，对文件做一个动作：
    append 追加一个字节 "z"；touch 把访问和修改时间设为 2001-09-09T01:46:40Z；truncate 截成 0 字节；delete 删除；
    replace 把同样内容的新文件改名换上来；hard-link 在 base/target.jsonl 建它的硬链接；
    symlink 把它改名成 base/target.jsonl，原处建指向它的符号链接；
    replace-sessions 把会话目录改名，原处新建目录并放一份同样内容的文件。
  这需要在读的途中插入动作，只能在 Go 的单元测试里核对，对真实的 biny-server 跳过。change 样例的 expected 是没有改动时的结果。
  requires 里的 unprivileged 表示不能是 root，不满足时跳过。
  expected 是 TypeScript 的结果，字段与第三节的 result 相同，但没有 file。firstUserMessage 和 lastAssistantMessage 的 UTF-8 超过
  4096 字节时换成 { "bytes", "sha256" }。params 覆盖了字段的样例，expected 仍是 TypeScript 读这份文件的结果。
  turnStatus 是 TypeScript 摘要里 lastTurnStatus 的 JSON 原文，只供 TypeScript 一侧核对，Go 不看。
  error 是 TypeScript 报错的文字，只留到行号；系统调用失败只留错误码。Go 不看。
  goError 是原因码，表示 Go 必须以它拒绝。TypeScript 报错的都带 goError；TypeScript 成功而 Go 必须拒绝的也带。
  两侧都枚举本目录的 *.json，不要写死清单，不进入 schema/。目录不存在或没有样例时应失败，不能跳过。

二、params
  path         string。会话文件的绝对路径。TypeScript 的 resolveSessionFileAt 给出的规范路径。
  size         TypeScript 在自己的句柄上 fstat 得到的大小。0 至 9007199254740991，写成不带正负号、小数点和指数的十进制整数。
  directories  { "workspace", "global", "globalSessions", "sessions" }，每一项是 { "path": string, "dev": string, "ino": string }。
               对应 src/session/store.ts 的 SessionStorageLocation：工作区、全局目录、全局目录下的 sessions、这个项目的会话目录。
               dev 和 ino 是不带前导零的十进制无符号 64 位整数。macOS 的 dev_t 是 32 位有符号数，按无符号 32 位写
               （Go：uint64(uint32(stat.Dev))）。
  全部必填。缺少、类型不对、为 null、数字的写法或范围不符，都返回 invalid_request。不认识的字段忽略，directories 里的也忽略。

三、result
  {
    "hasUserMessage": boolean,        有没有合格的用户消息。没有时 TypeScript 的摘要是 undefined，其余字段仍按规则给出。
    "firstUserMessage": string,       第一条合格用户消息清理后的文字；没有时是 ""。
    "lastAssistantMessage": string,   最后一条 content 非空的助手消息清理后的文字；没有时是 ""。
    "lastTurnStatus": null 或 { "line", "offset", "length" },
    "eventCount": 整数,                通过校验的事件数，也就是不是空行的行数。没有上限。
    "firstTime": string 或 null,      第一个有 time 的事件的 time，原样。
    "lastTime": string 或 null,       最后一个有 time 的事件的 time，原样。
    "file": { "dev", "ino", "size", "mtimeNs", "ctimeNs" }
  }
  每个字段都必须有，不能有其他字段。
  lastTurnStatus  最后一条 turn_status 的位置：line 从 1 数，空行也占行号；offset 是这一行第一个字节在文件里的偏移；
                  length 是这一行的字节数，不含 LF，含它前面的 CR。Go 不返回事件的内容：TypeScript 用自己的句柄读这一段，
                  走与现在相同的解析和校验得到事件对象（键的顺序、数字的写法和被丢掉的键都由它决定）。
  file            Go 打开的文件在开始读之前 fstat 的结果，都是十进制字符串。dev 的写法与第二节相同；mtimeNs 和 ctimeNs 是纪元以来的纳秒数，
                  可以为负。TypeScript 与自己句柄的 fstat 逐项比较，有一项不同就丢掉 Go 的结果。
  没有任何 time 时 TypeScript 用文件的 birthtime 和 mtime，Go 不管。

四、分行
  只读文件的前 size 个字节。只按字节 0x0A 分行，每个 0x0A 结束一行。size 为 0 时没有行，接受：没有用户消息，eventCount 为 0。
  size 不为 0 而第 size 个字节不是 0x0A 时整份拒绝（第七节第 8 条）。
  长度为 0 的行跳过，仍占行号。其余每一行必须恰好是一个合法的会话事件（第五节）。
  行尾的 CR 不去掉：它是 JSON 值之后允许的空白，所以 CRLF 正常；只有 CR、空格或制表符的行不是合法的 JSON。

五、哪些行合法
  1. 整行（不含 LF）是合法的 UTF-8（RFC 3629）。BOM 不是 JSON 的空白，行首有 BOM 就不合法。
  2. 恰好一个 JSON 值（RFC 8259），值的前后和记号之间只允许空格、制表符、CR。重复的键取最后一个，整体替换，type 也一样；
     键名区分大小写，键名里的转义先还原再比较。
  3. 值是对象，并且符合 schema/fields.json（第九节）：按 type 选 event/1<...> 的一种，同时符合 event/2（importSource）。
     没有列出的键忽略；只有 tool_execution 的 change 是 strict object，多一个键就不合法。
  4. runtime：可以没有；有的时候（包括 null）必须是对象：eventId 非空 string；eventSeq 1 至 9007199254740991 的整数；runId 和 turnId
     可以没有，有就必须是非空 string。其他键忽略。不检查编号是否连续或重复。
  5. turn_status 的 steps 是 0 至 9007199254740991 的整数。TypeScript 在没有 importSource 时还接受更大的整数（它的快速路径用
     Number.isInteger），Go 一律当作不合法。
  数字先按 IEEE 754 双精度就近舍入再判断，与 search-projection 第五节“数字”相同：1.0、1e0、9007199254740991.4 都是合格的整数，
  -0 当 0，求值为无穷的不合格。没有其他跨行的规则，事件数没有上限（50001 条也接受）。

六、取值
  合格的用户消息：type 是 user_message，并且不是排队回执。排队回执是 auditOnly 为 true 并且 metadata.queuedDelivery 是字符串 "steer" 或
  "queue"。取第一条，content 为空字符串也算。
  助手消息：取最后一条 content 不是空字符串的 assistant_message，不看 auditOnly。清理之后是空的也算，不再往前找。
  time 是任何字符串，原样返回，空字符串也算有。取值按行的先后，不按时间的先后。
  turn_status 的未知键嵌套很深时，TypeScript 能解析，但把摘要写进内存缓存时 structuredClone 会栈溢出并报错。开始报错的层数随 Node 的版本
  和当时的调用栈变化，实测数组约 3302 层（Node 26.12.1）和 2787 层（Node 22.23.2），对象约 2285 层和 1890 层，相差几层都正常。
  这一步在得到各项结果之后，用不用 Go 的结果都会经过，开始报错的层数和报错都相同，所以 Go 照常接受到 9996 层，不必为它拒绝。

  用户消息的清理（src/session/publicMessage.ts 的 publicUserMessage），依次：
    1. 开头匹配 /^<skill\b[^>]*\bname="([^"]+)"[^>]*>/u（\b 只认 ASCII 的 0-9 A-Z a-z _；[^>]* 贪婪，取最后一个能匹配的 name）：
       在匹配的末尾之后找第一个 "</skill>"，任务是它之后的文字去掉两端空白，找不到时是空的。
       任务非空得到 "Skill: " + name + LF LF + 任务，否则 "Skill: " + name。
    2. 找第一个 LF LF "This is a verifier-driven task."，位置大于 0 时：取它之前的文字，去掉末尾空白。
    3. 不以 "Continue the same project-level task autonomously." 开头：原样。
    4. 找第一个 LF LF "Original objective: "（末尾有一个空格），再从它的末尾开始找第一个 LF LF "Previous attempt feedback:"。
       都找到：取两者之间的文字，去掉两端空白；否则原样。没有找到前一个时，结果也是原样。
    空白是 search-projection/unicode/table.json 的 trimWhitespace。
  助手消息的清理与 search-projection 第六节完全相同。

七、拒绝规则和原因码
  按下面的顺序判断，取第一个命中的。前四条只看 params，不碰文件系统。
  1. invalid_request             params 不符合第二节。
  2. unsupported_platform        Windows。TypeScript 在 Windows 上不发请求。Go 在 Linux 和 macOS 之外的系统上都以它拒绝。
  3. unsupported_lone_surrogate  path 或四个目录的 path 里有单独的 UTF-16 代理项，按请求的原始 JSON 判断。
  4. unsupported_path            任何一个 path 不是规范化的绝对路径（定义同 read-page 第八节第 4 条）；或者五个路径的关系不对：
                                 globalSessions 是 global + "/sessions"；sessions 的上一级是 globalSessions；path 的上一级是 sessions，
                                 它的最后一段长于 ".jsonl"、以 ".jsonl" 结尾、不含反斜杠。
  5. 打开和核对（第八节第 1 至 3 步）按第八节的顺序进行，第一个不符合的一步决定原因，两种原因没有固定的先后：
     unsupported_file_access     系统调用失败，包括目录或文件不存在、没有权限、最后一段是符号链接（ELOOP）。
     unsupported_file_binding    调用都成功，但要求不成立。
  6. 四个目录先于会话文件：目录的身份不符而文件又不存在时是 unsupported_file_binding，目录不存在时是 unsupported_file_access。
  7. unsupported_file_size       params.size 大于 134217728（128 MiB）。TypeScript 的摘要没有这个上限。
  8. unsupported_file_tail       size 不为 0，第 size 个字节不是 0x0A。TypeScript 对没有换行的最后一行有三种结果：合法的计入，
                                 不是 JSON 的忽略，是 JSON 但不合法的报错。正在写入的文件可能停在任何位置，Go 不区分。
                                 先于所有的行判断，可以只读最后一个字节得到。
  9. 逐行，行号最小的有问题的那一行决定原因。同一行里按 a 至 h 的顺序：
     a. unsupported_line_length       这一行的字节数（不含 LF，含 CR）大于 16777215；或者按 WHATWG 规则解码（不合法的序列换成 U+FFFD）
                                      再编码之后大于 16777215。
     b. unsupported_invalid_event     不是合法的 UTF-8，或者不是合法的 JSON。这样的行不再看 c 至 g：里面的孤立代理项、过深的嵌套、
                                      __proto__、超出范围的数字写法都不决定原因。
     c. unsupported_lone_surrogate    与 search-projection 第九节第 1 条相同。c 至 f 都按这一行的原文判断，根不是对象也算，
                                      被后面的重复键覆盖掉的也算。
     d. unsupported_nesting_depth     嵌套超过 9996 层，同第 2 条。
     e. unsupported_proto_key         任何一层有键 __proto__，同第 3 条。
     f. unsupported_number_notation   数字的写法超出范围，同第 4 条。
     g. unsupported_timestamp_format  根是对象，解析后的值（重复键取最后一个）在下面任何一个位置是字符串但不是严格写法：
                                      type 是 user_message 或 assistant_message 时，contextState 的六个位置（search-projection 第九节第 5 条）；
                                      type 是 context_checkpoint 时，根上的 createdAt 和 parentCreatedAt。
                                      先于校验判断：这一行别的地方不合法、TypeScript 不接受这个时间，都还是这个原因。位置上不是字符串的
                                      不归这一条。严格写法是 24 个字符的 YYYY-MM-DDTHH:MM:SS.mmmZ，定义相同。
                                      其他时间只要求是字符串：事件自己的 time、model_request 的 startedAt 和 promptEpochCreatedAt、
                                      evidence 里的 checkpointCreatedAt。
     h. unsupported_invalid_event     不符合第五节第 3 至 5 条。
 10. 读到的字节少于 size：unsupported_file_change。读完之后的核对：调用失败是 unsupported_file_access，要求不成立是
     unsupported_file_binding，快照不同或者文件大小不等于 params.size 是 unsupported_file_change。
     文件比 size 长时，先按前 size 个字节判断第 8、9 条，没有问题再以这一条拒绝。
  cancelled、deadline_exceeded 可以在任何一步出现，与上面各条的先后不作规定。结果放不进一帧（16 MiB）时服务端对这条请求返回
  frame_too_large。以上错误都带请求 id，不关闭连接。Go 不返回部分结果。错误文字里不能有会话内容。
  新增的原因码只有 unsupported_invalid_event 和 unsupported_file_tail。它们和其他 unsupported_* 一样是正常的回复：只让这一份文件回退，
  不算进程失败，不进冷却。

八、打开和核对
  对应 src/session/store.ts 的 openSessionHandle、assertSessionBinding 和 assertSessionStorage。按这个顺序：
  1. 目录：依次对 workspace、global、globalSessions、sessions 做 lstat，调用失败是 unsupported_file_access；必须是目录、不是符号链接、
     dev 和 ino 与请求相同，否则是 unsupported_file_binding。再取 realpath(sessions)，失败是 access，与请求的写法不同是 binding
     （global 和 globalSessions 是它的前缀，不必另取）。
  2. 打开：O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC。失败是 access。
  3. 文件：fstat(描述符) 和 lstat(path) 都做完再判断，有一个失败就是 access。要求全部成立，否则是 binding：两者都是普通文件，
     lstat 的不是符号链接，两者的硬链接数都是 1，dev 和 ino 相同。取 fstat 的 dev、ino、size、mode、链接数、mtime、ctime（纳秒）作为快照。
  4. 按位置读，一次不超过 65536 字节，不动描述符的位置。
  5. 读完之后把第 1 步和第 3 步再做一遍，快照的七项都要与开始时相同，size 还要等于 params.size。
  6. 关闭描述符，任何出口都要关。
  取消和超时要在途中生效：打开之前、每次读之前、处理很长的一行的途中、最后的核对之前和之后都要检查。
  TypeScript 自己的句柄照旧在前后各核对一次。Go 的结果只有在它报告的 file 与 TypeScript 的句柄逐项相同、并且 TypeScript 后一次核对
  也没有变化时才会被采用。

九、字段清单 schema/fields.json
  写成“路径: 规则”，由 tests/helpers/contextStateSchema.ts 从 sessionEventSchema 生成，写法是 search-projection 第十二节的那一套，另外有：
    intersection        值要同时符合 路径/1 和 路径/2。
    union by K A|B      对象，K 的值是 A 或 B 之一，按它选 路径<A> 或 路径<B> 来校验；K 缺省或者是别的值不合格。
    strict object       没有列出的键也不合格。
    record              对象，键任意，每个值符合 路径{}。
    unknown             任何值，包括 null。optional unknown 就是没有要求。
    literal "x"         这个字符串。literal true  布尔值 true。
    length >= 1         不能是空字符串（或空数组）。
    > 0                 大于 0。
    refine              跨字段的规则，没有报错文字，只有两处：
      event/1<tool_execution>.change             operation 是 move 时必须有 destinationPath，不是 move 时不能有。
      event/1<tool_result>.optimization          savedTokens 等于 beforeTokens 减 afterTokens（双精度数，-0 等于 0）。
    refine "retryAfter precedes failedAt" 和 refine "Invalid timestamp" 见 search-projection 第十二节。
  runtime 不在清单里，见第五节第 4 条。
  turn_status 的 steps 在清单里是 safeint；TypeScript 的快速路径比它宽，见第五节第 5 条。
  schema/rules.json 是规则函数和手写校验（快速路径、runtime）的源码哈希，只供 TypeScript 一侧核对，Go 不看：清单里只有规则的报错文字，
  函数的内容变了看不出来。由 tests/helpers/eventRuleSources.ts 从语法树取得，注释和空白不算，被引用的同文件函数和常量一起算。
  两份文件与修订号绑定，见 tests/go-contract-session-summary.test.ts：那边增减字段、枚举值或限制，或者改了任何一处规则函数时测试失败，
  这时两侧的校验、清单、样例和修订号要一起改。其中与两种消息有关的部分也绑定 search.project 的修订号。
  只改写法、行为不变时，重新生成并更新那个测试里同一个修订号的哈希，不提高修订号。
  schema/summary.json 是校验之外那一段的源码哈希：分行、逐行解析、挑选事件、汇总和两种消息的清理，用法与 rules.json 相同。这里的函数
  改了，Go 的 session.summary 要同步核对；行为不变时重新生成就行。zod 的版本也由同一个测试文件固定：升级后重新核对两侧的校验。
  fields-* 样例按这份清单展开：每个字段的缺省、null、类型不对和限制两侧的值，各是一份文件。写法表在 schema/forms.ts。
  assistant_message 的 contextState 与 user_message 用同一个 schema，它的子字段只在 user_message 上展开（fields-context-state）。

十、比较规则：解析后逐项比较
  字符串按 UTF-16 码元逐个比较，不做规范化。null 与缺省不同。file 与测试自己 fstat 的结果比较。不逐字节比较响应：Go 默认把 < > & 和
  U+2028、U+2029 写成转义，解析后的值相同。带 goError 的只核对原因码。

十一、握手里的修订号
  hello 的 revisions 增加 "session.summary": 1。行为改变时两侧一起加一；客户端在值不相等时回退，原因是 method_revision_mismatch。

重新生成
  在仓库根目录以普通用户运行：node --import tsx tests/fixtures/go-contract/session-summary/generate.ts
  expected、turnStatus、error 和 variants 里的 goError 由脚本得到，不要手工修改：结果来自现有的 TypeScript 实现，variants 的 goError 来自
  tests/helpers/sessionSummaryRefusal.ts。其余样例的 goError 手写在 cases-*.ts 里，脚本用同一个函数核对。
  Node 22.23.2 和 Node 26.12.1 生成的样例逐字节相同。
