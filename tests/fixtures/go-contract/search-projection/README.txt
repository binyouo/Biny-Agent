会话搜索索引的纯计算段（search-projection）契约样例

固定 src/session/searchProjection.ts 中 projectSessionSearchBatch 的行为，供 TypeScript 和 Go 两侧核对。
方法名 search.project，修订号 2，开关 goBackend.modules.searchProjection。
Go 算出的行由 TypeScript 写进 SQLite 索引，关掉开关之后仍然会被读到。所以 Go 接受的每一个输入，结果必须与
TypeScript 逐字段完全相同；做不到的输入类别 Go 必须整批拒绝。没有折中，没有对单个样例的特殊处理。

一、样例格式
  每个 *.json 是一个样例：{ "name", "input", "expected", "goError"? }，name 与文件名相同。
  input 是一批行的完整字节，二选一：
    { "text": "..." }    按 UTF-8 编码得到字节
    { "base64": "..." }  解码得到字节，只用于不是合法 UTF-8 的输入
  expected 是返回值，见第三节。
  goError 是错误码，表示 Go 的纯函数和 search.project 方法都必须以它拒绝，不能返回结果。这时 expected 仍是
  TypeScript 的结果。
  两侧都枚举本目录的 *.json，不要写死清单，不进入子目录。目录不存在或没有样例时应失败，不能跳过。
  样例输入写在 cases-*.ts 里，unicode/ 是按码点的对照表（第八节），context-state/fields.json 是 contextState 的字段清单
  （第十二节）。

二、params
  contentBase64  string，必填。一批行的字节的标准 base64（带填充）。缺少、不是字符串、为 null 或不是合法 base64 时
                 返回 invalid_request。不认识的字段忽略。
  TypeScript 不发送超过 4 MiB（4194304 字节，编码前）的批，这样的批直接由 TypeScript 计算。
  Go 自己也检查：解码后的字节超过 4194304 时返回 invalid_request，恰好 4194304 字节的照常处理。

三、result
  { "rows": [ { "line", "messageId"?, "role", "time"?, "content", "tokens" } ] }
  rows       永远是数组，没有行时是 []，不是 null，也不能省略。按 line 严格递增。result 里不能有其他字段。
  line       正整数。这条消息在这一批里的行号，从 1 开始。每个 LF 结束一行，空行、损坏的行、其他事件都占行号。
  messageId  string。事件里有 messageId 键时原样返回，空字符串也返回；没有这个键时省略，不能写成 null 或 ""。
  role       "user" 或 "assistant"，对应 type 为 user_message 和 assistant_message。
  time       string。规则与 messageId 相同。不解析，不校验格式。
  content    string。写进索引的正文：用户消息是事件的 content 原文，助手消息是清理之后的文本（第六节）。
  tokens     string。分词结果用一个空格（U+0020）连接成的一个字符串，不是数组；没有词时是 ""（第七节）。
  行里不能有其他字段。

四、分行和解码
  1. 按字节 0x0A 分行。只处理以 0x0A 结束的行；最后一个 0x0A 之后的字节还不是完整的行，不处理、不报错、
     不参与任何拒绝判断（last-line-*、lone-surrogate-in-incomplete-last-line）。0x0D 不是行结束符。
     一行的字节（不含 0x0A）超过 16777215（16 MiB 减 1，src/session/limits.ts 的 maxSessionEventLineBytes）时跳过
     这一行：占行号，不解码，不产生结果，也不参与拒绝判断。两端都写了这个判断（projectSessionSearchBatch 和 Go 的
     Project）。Go 先拒绝超过 4 MiB 的批，search.project 走不到这里，所以没有样例。
  2. 每一行的字节（不含 0x0A）按 WHATWG 规则解码成文字：不合法的 UTF-8 换成 U+FFFD，被截断的多字节序列整体
     换成一个，开头的 EF BB BF 不删除（invalid-utf8）。与 usage-scan 的解码相同。
  3. 去掉两端的空白。空白是第八节 trimWhitespace 的 25 个码点，包括 U+FEFF、U+00A0、U+2028、U+3000，
     不包括 U+0085、U+200B、U+180E。去掉之后为空的行不产生结果。
  4. 剩下的文字必须是恰好一个 JSON 值（RFC 8259，值的前后和记号之间只允许空格、制表符、CR、LF）。不是的行算
     损坏，不产生结果，也不参与拒绝判断：损坏的行里有单独的代理项、过深的嵌套、__proto__ 或超出范围的数字写法
     都只是跳过。
     JavaScript 的 JSON.parse 接受的写法就是标准 JSON：不接受多余的逗号、前导零、NaN、单引号、字符串里未转义的
     控制字符（U+0000 至 U+001F）、一行两个值。U+007F、U+2028、U+2029 可以直接出现在字符串里。
  5. 重复的键取最后一个，整体替换，不合并。键名区分大小写，逐字比较；键名里的转义先还原再比较。
     Go 的 encoding/json 结构体字段匹配不区分大小写，不能直接用来取这些字段（key-case）。
  6. 根不是对象（数组、字符串、数字、true、false、null）的行不产生结果。

五、哪些行产生结果
  先做拒绝判断（第九节），再按下面的规则。type 取根对象最后一个 type 键的值。
  type 不是字符串 "user_message" 或 "assistant_message" 的行不产生结果，其余字段不看。
  这两种消息要通过下面的校验，任何一项不满足就不产生结果（不是错误）。“可省略”指没有这个键；值为 null 不算省略，
  按类型不对处理。“对象”指 JSON 对象，不含数组和 null。没有列出的键一律忽略，不校验。

  两种消息共有：
    content          必填，string。
    metadata         可省略，对象。内容不校验。
    messageId parentMessageId slotId time   可省略，string（可以为空）。
    auditOnly        可省略，boolean。
    importSource     可省略，对象：format 必填，是 "claude"、"chatgpt"、"codex" 之一；record 必填，正整数；
                     conversationId toolCallId messageId parentMessageId 可省略，非空 string。其他键忽略。
    runtime          可省略，对象：eventId 必填，非空 string；eventSeq 必填，正整数；runId turnId 可省略，非空 string。
                     其他键忽略。
    contextState     可省略，对象，规则见第十二节。不合法时（包括 null）这一行不产生结果，同一批的其他行不受影响。
                     里面的时间写法不在第九节第 5 条的范围内时不是“不产生结果”，而是整批拒绝。
  只属于 user_message：
    attachments      可省略，数组，每项是对象：name mimeType path 必填，string（可以为空）；size 可省略，非负整数。
                     其他键忽略。
    skills           可省略，string 数组。
    preparationUsage 可省略，对象数组。对象的内容不校验。
  只属于 assistant_message：
    reasoningContent replyToMessageId retryOfMessageId   可省略，string。
    reasoningBlocks  可省略，数组，每项是对象：text 必填，string；providerOptions 可省略，对象。其他键忽略。
    usage            可省略，对象。内容不校验。
    relatedUsage     可省略，对象数组。
  只属于另一种消息的键是未知键：user_message 上的 usage、reasoningBlocks，assistant_message 上的 attachments、
  skills 等都不校验（unknown-keys-are-ignored）。

  数字：先按 IEEE 754 双精度就近舍入得到值，再判断。“整数”指舍入后的值是整数且绝对值不超过 9007199254740991；
  “正整数”还要求不小于 1，“非负整数”要求不小于 0，-0 算 0。所以 1.0、1e0、100e-2、0.9999999999999999999、
  9007199254740991.4 都合格，9007199254740991.5、9007199254740992、1e400、1e-400（对正整数）不合格。
  不能用 Go 的 json.Number 转 int64 或按文本判断（number-notation）。
  写法超出第九节第 4 条范围的数字（指数的绝对值不小于 1000，或者指数之前的数字字符多于 100 个）走不到这里：
  不论它在哪个键上，Go 整批拒绝。在范围之内，Go 的 strconv.ParseFloat 与 JSON.parse 得到的双精度值逐位相同
  （number-exponent-at-limit、number-mantissa-at-limit）。范围之外实测有不相同的写法，既会漏行也会多行
  （number-exponent-go-*、number-mantissa-tie-go-*），证据见第九节第 4 条。

  排队回执不产生结果：type 是 user_message，auditOnly 是 true，并且 metadata 里 queuedDelivery 的值是字符串
  "steer" 或 "queue"（queued-receipts）。assistant_message 没有这条规则。
  通过校验又不是回执的消息：算出 content（用户消息取原文，助手消息按第六节清理），content 去掉两端空白
  （第八节 trimWhitespace）后为空就不产生结果；否则产生一行，content 是没有去掉空白的那个值。

六、助手消息的文本清理
  只对 assistant_message 做，user_message 的 content 原样使用。来源是 src/session/publicMessage.ts 的
  publicAssistantMessage。所有标签区分大小写，逐字比较。依次做三步。

  第一步，去掉推理段。把 content 切成行：每行到 LF 为止并包含这个 LF；最后没有 LF 的非空剩余部分也是一行。CR 不分行。
  状态：thinking（初始为否）、fence（初始没有）、output（初始为空）。逐行按下面的顺序处理：
    a. 围栏标记：行首 0 到 3 个空格（U+0020，制表符不算）之后，连续 3 个以上的 ` 或连续 3 个以上的 ~，取这一整串同种字符。
       thinking 为否并且这一行有围栏标记时：
         - 没有 fence：fence 记为这串字符。
         - 有 fence：标记的字符与 fence 相同、长度不小于 fence，并且标记之后只有空格和制表符，再往后是
           行尾、LF、CR LF 或单独一个 CR（然后行尾）之一，这时清除 fence。否则 fence 不变。
       然后这一行原样加入 output，处理下一行。
    b. 有 fence：这一行原样加入 output，处理下一行。
    c. thinking 为否，并且这一行以“零个或多个空白，然后 <think> 或 <thinking>”开头：thinking 置为是，从行里删掉这段开头
       （空白连同标签）。空白是第八节 regexWhitespace 的 25 个码点。
    d. thinking 为是：在这一行（c 删过之后）里找最靠前的 </think> 或 </thinking>。找不到就丢弃这一行，处理下一行。
       找到就把 thinking 置为否，这一行只保留标签之后的部分，接着做 f。同一行里之后的 <think> 不再处理。
    e. thinking 为否（并且 c 没有命中）：这一行以“零个或多个空白，然后 </think> 或 </thinking>”开头，并且标签后面紧跟
       一个空白或者就是这一行的结尾，这时结束第一步，这一行和之后的所有行都丢弃。
    f. 这一行不以 LF 结尾，去掉两端空白（trimWhitespace）后非空，并且去掉空白后的文字是 <think>、<thinking>、</think>、
       </thinking> 其中之一的前缀（包括相等），这时结束第一步，这一行丢弃。
    g. 这一行加入 output。
  第一步的结果是 output。thinking 为是的时候不识别围栏；有 fence 的时候不识别推理标签。

  第二步，删掉通知块。从左到右找 <biny_notification>，再找它之后最近的 </biny_notification>，把两个标签和中间的内容
  （可以跨行，可以含另一个开始标签）一起删掉，从删除处之后接着找。删除后拼接出来的新标签不再处理。围栏里的也删。

  第三步，截掉没有闭合的通知。
    - 第二步的结果里还有 <biny_notification>：只保留第一个之前的部分。
    - 否则，结果的结尾是 <biny_notification> 的前 n 个字符，n 取 18 到 1 里能成立的最大值：去掉这 n 个字符。只做一次。

七、分词
  输入是第三节的 content（助手消息是清理之后的）。来源是 src/agent/context/memoryFormat.ts 的 tokenizeMemoryText：
  先对整个字符串调用 JavaScript 的 toLowerCase，再取词。toLowerCase 是完整的 Unicode 映射，还带词尾 sigma 的前后文规则，
  但取词只关心每个 UTF-16 码元属于哪一类，所以可以不实现小写映射，逐码点归类（第八节 tokenKinds，只有这些）：
    A 类（词字符）：a-z、0-9、_ $ . / -；A-Z 按对应的小写字母计；U+212A（开尔文符号）按 k 计。
    U+0130（带点的大写 I）：按一个 i 计，并且它后面紧接着一个分隔。它的小写是 i 加 U+0307，后者不是词字符。
    C 类：U+3040 至 U+30FF、U+3400 至 U+4DBF、U+4E00 至 U+9FFF、U+F900 至 U+FAFF。小写映射不改变它们。
    其他码点都是分隔：其余全部非 ASCII 字母（é、σ、ς、全角字母、韩文）、半角片假名、补充平面的汉字和 emoji、空白、标点。
  取词：
    1. A 类词：最长的连续 A 类字符算一段，长度不小于 2 的是一个词，写成小写。长度为 1 的不是词。
    2. C 类词：最长的连续 C 类字符算一段。只有一个字时这个字是一个词；否则每相邻两个字是一个词（第 i 个和第 i+1 个）。
    3. 顺序：先是全部 A 类词，按出现的先后；然后是全部 C 类词，按出现的先后。重复的词只留第一次出现的位置。
    4. 用一个空格连接成 tokens。
  TypeScript 的实现有 16777215 个词的上限，一批不超过 4 MiB 时达不到，Go 不实现。

八、Unicode 对照表（unicode/table.json）
  由 Node 逐个码点（U+0000 至 U+10FFFF）实测得到，不手写。数字都是十进制码点。
    trimWhitespace             String.prototype.trim 去掉的码点。
    regexWhitespace            正则 \s 匹配的码点，带不带 u 标志都一样。目前与 trimWhitespace 相同，都是 25 个。
    lowerCase                  [码点, [小写后的码点序列]]，单独对这个码点调用 toLowerCase，只列结果不同的。不含代理项。
    contextDependentLowerCase  小写结果取决于前后文字的码点。目前只有 931（U+03A3）。
    finalSigmaSamples          [[前面的码点], [后面的码点], [整串小写后的码点]]，中间是 U+03A3。
    tokenKinds                 [起, 止, 类别]，第七节的归类。类别按小写结果的每个码元写一个字母：a 是 A 类，c 是 C 类，- 是分隔。
                               只列类别里有 a 或 c 的码点，没有列出的都是分隔。
  Go 的测试对全部码点逐个核对自己的实现：空白集合、tokenKinds，以及用到 toLowerCase 时的 lowerCase 和
  finalSigmaSamples。按第七节实现分词时不需要 lowerCase，只需要核对 tokenKinds。
  Node 22.23.2（Unicode 17.0，ICU 78.2）和 Node 26.12.1（Unicode 17.0，ICU 78.3）生成的文件逐字节相同，所以没有
  需要 Go 额外拒绝的码点。
  tests/go-contract.test.ts 核对这个文件里决定索引内容的部分与当前运行的 Node 一致：trimWhitespace、regexWhitespace、
  tokenKinds、contextDependentLowerCase、finalSigmaSamples，以及 lowerCase 里落在 tokenKinds 范围内的码点（它们的
  小写结果里有词字符，决定词的文字）。这些部分不一致时，要把有差异的码点列进第九节并提高修订号。
  lowerCase 的其余条目不做硬性核对。理由：小写只用在分词里（第七节），content 不做小写；一个码点和它的小写结果都
  属于分隔时，有没有这条映射不改变 tokens。Node 26.13.1（Unicode 18.0，ICU 79.1）的 lowerCase 比这张表多 20 条
  （U+A7DD、U+A7E2、U+AB6C、U+AB6D 和 U+1DF40 至 U+1DF7E 之间的 16 个），原字符和小写结果全部是分隔，其余各项
  与表相同；把它们放进分词，结果与换成普通分隔符时相同。
  生成：在仓库根目录运行 node --import tsx tests/fixtures/go-contract/search-projection/unicode/generate.ts

九、Go 必须拒绝的输入
  Go 对整批返回错误码，不返回部分结果。调用方随后用 TypeScript 重新计算这一批，写进索引的内容不变。
  只检查完整的行（以 LF 结束），并且只检查按第四节是合法 JSON 的行；空行和损坏的行不检查。
  一行里按下面的顺序判断，取第一种；多行都有问题时取行号最小的那一行的原因（refusal-order-*）。
  前四种按这一行的原文判断，不按解析后的值：被后面的重复键整体覆盖掉的值里有这些内容也要拒绝
  （*-in-overwritten-*）。第 5 种按解析后的值判断：每一层的重复键都取最后一个，被覆盖掉的时间不算。
  1. unsupported_lone_surrogate：这一行任何一个字符串（键或值，任何层，根不是对象也算）里有单独的 UTF-16 代理项转义，
     例如 \ud800 后面没有紧跟 \udc00 至 \udfff 的转义。Go 字符串不能保存它，会换成 U+FFFD，正文和 messageId 就不同了。
     按 JSON 转义规则逐个读取，不能搜索字符串：两个反斜杠加 ud800 是普通文字（escaped-keys-and-values）。
     直接写在文件里的代理项字节（ED A0 80）在解码时已经变成 U+FFFD，不属于这一条（invalid-utf8）。
  2. unsupported_nesting_depth：这一行的嵌套超过 9996 层，根的对象或数组算第 1 层，与 usage-scan 相同。
     字符串里的括号不算（brackets-inside-strings-are-not-nesting）。
  3. unsupported_proto_key：这一行任何一个对象（任何层）有键 __proto__，键名里的转义先还原。JSON.parse 把它当作普通的键，
     但 TypeScript 的校验库怎么对待它取决于库的内部实现，Go 不猜测。只是相似的键名不算（proto-key-near-misses）。
  4. unsupported_number_notation：这一行字符串之外的任何一个 JSON 数字记号（任何层，任何键的值或数组元素，根就是
     数字也算）满足下面任意一条。两条共用这一个原因码。
       a. 指数太长：有指数部分，并且指数去掉正负号和前导零之后多于 3 位数字，也就是指数的绝对值不小于 1000。
          1e1000、1E-1000、0e+0001000 拒绝；1e999、1E-999、1e+0000999、1e0000001 不拒绝。
       b. 数字太多：指数之前的数字字符（0 到 9）多于 100 个。整数部分和小数部分的每一个数字字符都算，包括整数部分
          单独的那个 0、小数点后面的零和末尾的零；负号、小数点、e 或 E 和指数部分不算。没有指数时数整个记号。
          恰好 100 个不拒绝，101 个拒绝：1 后面 99 个 0 不拒绝，后面 100 个 0 拒绝；1. 后面 99 个数字不拒绝，
          后面 100 个拒绝；0. 后面 99 个数字不拒绝（连同前面的 0 共 100 个），后面 100 个拒绝。
     只看写法，不看值，也不看这个数字有没有被用到：值是 0 的 0e1000、未知键里的、其他事件里的、根不是对象的、
     被后面的重复键覆盖掉的都拒绝（number-exponent-*、number-mantissa-*）。字符串（键或值）里同样的字符不是数字
     记号，不算（number-text-in-strings）。损坏的行和最后一个 LF 之后的内容不检查，与前三种相同。
     原因：eventSeq、record、size 要判断数字的值是不是整数，Go 用 strconv.ParseFloat 求值。范围之外它的结果会与
     JSON.parse 不同而且不报错，于是漏行或多行（number-exponent-go-*、number-mantissa-tie-go-*）。
     实测比较双精度值的位模式。Node 22.23.2 与 Node 26.12.1 在全部记号上相同。Go 量了两个版本：server-go 的 go.mod
     指定的 1.27.3（biny-server 由它构建）和 1.26.5。
       - 范围之内的 765516 个记号（舍入分界的两侧、安全整数的分界、上溢和下溢的边缘、随机写法；数字字符最多
         100 个，指数的绝对值最大 999），Node 与两个 Go 版本完全相同。
       - 不限范围的 26220 个记号里，Node 与 Go 1.27.3 有 999 个不同，与 Go 1.26.5 有 1075 个不同，全部在范围之外：
         整数部分超过 800 位数字的分别是 997 个和 1073 个，其余各 2 个的指数绝对值不小于 100000。不同的记号里没有
         整数部分 800 位以内并且指数绝对值小于 100000 的；小数部分到 4000001 位都一致。
       - 两个版本出错的写法不一样。Go 1.27.3：贴着舍入分界的整数写到 801 位时出错，漏行和多行都有
         （number-mantissa-tie-go-*）；1 后面补 0 的写法到 5000 位都一致。Go 1.26.5：1 后面 800 个 0 再写 e-800，
         Node 得 1，Go 得 0.1（number-mantissa-go-*，这两个样例在 Go 1.27.3 上两端一致）。指数 100000 的两个样例
         （number-exponent-go-*）在 Go 1.27.3 上出错，指数 99999 的同样写法一致。
       - 出错的原因没有查清。Go 1.26.5 上有一个观察与“整数部分超过 800 位就出错”对不上：1 后面 820 个 0 再写
         e-799，两端都得 1e21。
     规则的范围远在出错的位置之内，不依赖对原因的解释。按最短写法写出的双精度数最多 17 位有效数字，指数的绝对值
     不超过 324，正常写入的会话文件碰不到这条规则。
  5. unsupported_timestamp_format：根是对象，最后一个 type 是 "user_message" 或 "assistant_message"，并且根对象的 contextState
     在下面六个位置的任何一个上是字符串，但不是严格写法：
       budget.measuredAt、usageAnchor.measuredAt、lastCompactedAt、promptEpochCreatedAt、checkpoint.createdAt、
       checkpoint.parentCreatedAt
     严格写法恰好 24 个字符：YYYY-MM-DDTHH:MM:SS.mmmZ。年 0000 至 9999，月 01 至 12，日在当月真实存在（公历闰年规则，
     0000 和 2000 是闰年，1900 不是），时 00 至 23，分和秒 00 至 59，毫秒恰好 3 位。T 和 Z 大写，数字只能是 ASCII 的
     0 至 9，前后不能有空白。严格写法 TypeScript 全部接受，所以按合格处理，不再判断别的。
     与“不产生结果”的界线：
       - 位置上是字符串、不是严格写法：整批拒绝，不论 TypeScript 是否接受它（24:00:00.000 接受，"not a time" 不接受），
         也不论这条消息或 contextState 的其余部分是否合法、是不是回执、正文是否为空（context-state-time-*）。
       - 位置上没有这个键：可省略的四个位置合格；usageAnchor.measuredAt 和 checkpoint.createdAt 必填，缺少就是不合法，
         这一行不产生结果，不拒绝。
       - 位置上是数字、null、布尔、数组、对象：不合法，这一行不产生结果，不拒绝。
       - 上层（contextState、budget、usageAnchor、checkpoint）缺省或者不是对象：这个位置不存在，不拒绝。
     所以这个判断要在第五节的校验之前做完：先遇到别的不合法就跳过这一行，会漏掉应有的拒绝。
     不算这六个位置的：evidence 里的 checkpointCreatedAt（任何字符串都合格）、未知的键、键名大小写不同的键、其他类型的
     事件、metadata 里面的 contextState、事件自己的 time（context-state-time-near-misses、context-state-near-misses）。
     原因：TypeScript 用 Date.parse 校验这些时间，它接受的写法取决于 JavaScript 引擎（"1"、"x 2026" 都算合法），Go 不能
     精确复现，而校验不通过时 TypeScript 不索引这条消息。正常写入的时间都来自 toISOString()，就是严格写法；
     导入的 Biny 会话包里可能有别的写法。
  修订号 1 的 unsupported_message_field（带 contextState 的批整批拒绝）已经取消，修订号 2 不再返回它。
  invalid_request、cancelled、deadline_exceeded、frame_too_large 沿用协议原有的含义。结果放不进一帧（16 MiB）时
  服务端对这条请求返回 frame_too_large，调用方改用 TypeScript。以上错误都带请求 id，不关闭连接。
  取消和超时要在处理途中生效，不能等整批算完；一行很长时也不能等这一行算完。

十、比较规则：解析后逐项比较
  rows 的长度、顺序和每一行的每个字段必须完全相同。字符串按 UTF-16 码元逐个比较，不做规范化，不忽略空白和大小写。
  缺省与 null 不同，与 "" 也不同：没有 messageId 或 time 时必须省略这个键。对象键的顺序不参与比较。
  不逐字节比较响应：Go 默认把 < > & 和 U+2028、U+2029 写成转义，解析后的值相同。
  带 goError 的样例只核对错误码。

十一、握手里的修订号
  hello 的 revisions 里是 "search.project": 2。行为改变时两侧一起加一；客户端在值不相等时回退，
  原因是 method_revision_mismatch。
  1  带 contextState 的消息使整批被拒绝。
  2  校验 contextState；只有时间写法不严格时才拒绝整批。

十二、contextState 的校验
  规则来自 src/session/contextSchema.ts。全部字段在 context-state/fields.json 里，写成“路径: 规则”，路径里的 [] 是数组的
  每个元素。tests/go-contract-context-state.test.ts 核对这份清单与 TypeScript 的实现一致：那边增减字段、枚举值或限制时，
  这个测试失败。这时两侧的校验、清单、样例和修订号要一起改。只改 TypeScript 的话，Go 会静默漏行或多行，而且留在索引里。
  规则的写法：
    optional         可省略。没有这个词的必填。值为 null 从不算省略，一律不合法（checkpoint.state 的 promises 和 waitingOn
                     也一样：可以没有，不能是 null）。上层不存在时不看下层。
    object           JSON 对象，不含数组和 null。没有列出的键一律忽略，不校验。
    array            JSON 数组，可以为空；length >= 1 的不能为空（只有 evidence[].references）。每个元素都要合格。
    string           任何字符串，可以为空。toolSchemaHash 和 instructionsHash 也只要求是字符串。
    boolean          true 或 false。
    enum a|b         列出的字符串之一，区分大小写，逐字比较。
    literal 1        值等于 1 的数字，1.0 也算；字符串 "1" 不算。
    number           数字，求值规则见第五节，必须有限：1e999 不合格。可以是小数，没有列出上界的可以超过安全整数。
                     “>= 0”“<= 1”按求值之后的双精度数比较，包括相等；-0 和求值为 -0 的 -1e-400 算 0。
    safeint          求值之后是整数，并且绝对值不超过 9007199254740991。
    /^[a-f0-9]{64}$/u  恰好 64 个字符，只能是 0-9 和小写 a-f，末尾多一个换行也不合格。
    refine "Invalid timestamp"              时间，见第九节第 5 条。通过拒绝判断之后，是字符串就合格。
    refine "retryAfter precedes failedAt"   求值之后 retryAfter 不小于 failedAt，相等合格。
  按字段成组的样例是 context-state-fields-*：以 -valid 结尾的每一行都产生结果，以 -invalid 结尾的一行都不产生，正文写明是
  哪个字段的第几种写法。写法表在 context-state/forms.ts。

重新生成
  在仓库根目录运行：node --import tsx tests/fixtures/go-contract/search-projection/generate.ts
  expected 由脚本调用现有 TypeScript 实现得到，不要手工修改。输入写在 cases-*.ts 里，goError 写在 cases-refused.ts 里。
  Node 22.23.2 和 Node 26.12.1 生成的样例逐字节相同。行为有意改变时重新生成，并检查差异。
