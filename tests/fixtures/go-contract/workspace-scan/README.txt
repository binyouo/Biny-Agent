工作区文件扫描（workspace-scan）契约样例

固定 src/workspace/workspaceScan.ts 中 scanWorkspace 的行为，供 TypeScript 和 Go 两侧核对。
方法名 workspace.scan，修订号 1，开关 goBackend.modules.workspaceScan。

一、样例格式
  每个 *.json 是一个样例：{ "name", "tree", "params", "expected", "goError"?, "caseMatters"? }，name 与文件名相同。
  tree 是要建的目录树，按顺序建，缺少的上级目录自动补上，文件都是空的：
    { "path", "type": "file" }  { "path", "type": "directory" }  { "path", "type": "symlink", "target" }
    path 相对 root，用 / 分隔；其中的反斜杠是文件名里的普通字符。target 原样写进软链。
  每个样例新建一个临时目录 base，布局固定：
    base/root/                扫描的根目录，tree 建在这里
    base/outside/secret.txt   根外的文件，软链用 ../outside 指向它
  params 里没有 root，测试把 base/root 的绝对路径填进去。其余字段原样发送。
    Go 的测试要保留 params 的原始 JSON 再加上 root，不能先解析成 Go 字符串：单独的代理项会在解析时丢失。
  expected 是返回值，不含绝对路径。
  goError 是错误码，表示 Go 必须以它拒绝，不能返回结果。这时 expected 仍是 TypeScript 的结果。
  caseMatters 为 true 表示结果取决于 globIgnoreCase。Go 照 params 执行，不用看这个字段；TypeScript 的大小写规则由系统
  决定，只在与当前系统一致时核对。
  两侧都枚举本目录的 *.json，不要写死清单。目录不存在或没有样例时应失败，不能跳过。

二、params
  root            string，必填。工作区根目录的绝对路径。它本身是软链时跟随。
  ignore          string[]，必填，可以为空数组。
  limit           正整数，必填。最多返回多少个文件。
  relativeRoot    string，必填，非空。只扫描这个目录或文件，相对 root，用 / 分隔，已经规范化；"." 表示整个工作区。
  globIgnoreCase  boolean，必填。TypeScript 按当前系统的 path.matchesGlob 填写（macOS 为 true，Linux 为 false）。
                  Go 不要自己按系统判断。
  glob            string，可省略。匹配相对 root 的完整路径，不是相对 relativeRoot。
  cursor          string，可省略，非空。只返回排在它之后的路径。
  缺少必填字段、类型不对、值为 null、root 不是绝对路径、limit 不是正整数，都返回 invalid_request。不认识的字段忽略。

三、result
  files               string[]，永远是数组。相对 root，用 / 分隔，顺序见第四节。
  skippedDirectories  string[]，永远是数组。读取失败而整个跳过的目录，相对 root，用 / 分隔，根目录写作 "."。
    - 只记录真正进入过的目录：没有被忽略、在 relativeRoot 和 cursor 的范围内，并且进入时还没有达到 limit。
      预读失败但后来没有进入的不算。顺序是遍历顺序。
    - 任何读取失败都算（无权限、目录刚被删除等），不返回错误，继续扫描其余目录。一个目录只读到一部分也算失败，
      不使用已经读到的部分。
    - 样例里它总是 []，因为权限不能写进样例。两侧各自测试。

四、遍历
  从 root 开始深度优先。每个目录读出全部条目，排序，再逐个处理：
  1. 已有 limit 个文件时结束整个扫描。
  2. 相对路径被忽略规则或凭据规则排除时跳过，目录则整个跳过。
  3. 目录：在范围内才进入（见下）。
  4. 普通文件：满足下面三个条件时加入 files。
     在 relativeRoot 内；没有 glob 或者 glob 匹配；没有 cursor 或者路径排在 cursor 之后。
  5. 其他类型（软链、套接字、管道、设备）跳过，不计数，也不出现在 skippedDirectories 里。
     软链一律不跟随，不论指向根内还是根外、文件还是目录。
     类型取自读目录时得到的条目类型，不要再逐条取文件信息：目录可读但不能进入时（权限 0600），其中的文件照常列出，
     其中的子目录因为读不了而进入 skippedDirectories。只有系统没有给出类型时才用 lstat。

  排序：目录用 名字 + "/"，其他条目用名字，按 UTF-16 码元逐个比较。所以 a-b、a.b 在目录 a 的内容之前，a0 在之后。
    码元顺序与 UTF-8 字节顺序、码点顺序不同：U+1F600 的第一个码元是 D83D，排在 U+E000 和 U+FF01 之前。
  在 relativeRoot 内：relativeRoot 为 "."，或路径等于它，或路径以 relativeRoot + "/" 开头。
  目录在范围内，两个条件都满足：
    - 它在 relativeRoot 内，或者 relativeRoot 在它里面（它是 relativeRoot 的上级）。
    - 没有 cursor；或者 目录路径 + "/" 按码元比较大于等于 cursor；或者 cursor 以 目录路径 + "/" 开头。
  cursor 不必是存在的文件。比较是对完整路径字符串做码元比较，路径严格大于 cursor 才返回。
  limit 只数加入 files 的文件。结果恰好有 limit 个时，调用方不能据此判断还有没有更多，所以会多要一个。
  relativeRoot 不存在、是软链或被忽略时，结果为空，不是错误。它是文件时只返回这个文件。

五、忽略规则和凭据规则
  两条规则都作用于相对 root 的路径。先把路径按 / 和反斜杠切成段，丢掉空段（文件名里的反斜杠也切）。
  一律区分大小写，逐字比较，没有通配。
  忽略规则：任何一段等于 ignore 里的任何一项，就排除。ignore 里的空字符串、含 / 或反斜杠的项因此永远不会命中。
  凭据规则，不受 ignore 影响，满足任一条就排除：
    - 任何一段是 .biny .agent .ssh .aws .azure .direnv .gnupg
    - 最后一段是 .env config.json .envrc .git-credentials .npmrc .pypirc .netrc
    - 最后一段以 .env. 或 config.json. 开头
  对文件和目录同样适用：名叫 .env 的目录也整个跳过。
  这是全部规则，可以在 Go 里完整实现，没有需要留在 TypeScript 的部分。来源是 src/workspace/ignore.ts 和
  src/utils/secrets.ts 的 isProtectedCredentialPath，改动时要同时提高修订号。
  Go 的结果返回后，TypeScript 还会用自己的规则逐条复查；有一条不该出现就丢弃整个结果。

六、glob 子集
  不在子集内的写法返回 unsupported_glob，即使目录是空的。TypeScript 发送前用 src/runtime/goBackend/goGlob.ts 做同样的判断。

  glob     = segment *( "/" segment )
  segment  = "**" / 1*piece
  piece    = "*" / "?" / class / braces / literal
  class    = "[" [ "!" / "^" ] 1*item [ "-" ] "]"
  item     = word [ "-" word ]            范围的前一个字符不能大于后一个
  word     = A-Z / a-z / 0-9 / "_"
  braces   = "{" option 1*( "," option ) "}"
  option   = *piece                       不含 braces、逗号和 /，可以为空
  literal  = 除 / * ? [ ] { } 反斜杠和控制字符（U+0000 至 U+001F、U+007F）以外的任何字符
  花括号外的逗号是 literal。option 里的 1..3 也是 literal，因为有逗号时不是范围。

  还要满足：
    - 含有 * ? class 或 braces 的段只能有 ASCII 字符（U+0020 至 U+007E）。纯 literal 的段可以有其他字符。
    - "(" 前面不能是 ? * + @ ! { } 或逗号。其他位置的括号是 literal。
    - "{" 前面不能是 $。
    - 两个 "**" 段不能相邻。
    - 展开花括号之后，任何一段都不能为空，不能是 "." 或 ".."，也不能含有 "**"（单独成段、没有花括号的 "**" 除外）。
    - 长度不超过 1024 个 UTF-16 码元；各组 option 数量的乘积不超过 256；"**" 段不超过 2 个。
      三个以上时 Node 算错中间各段的查找范围，会漏掉本该匹配的路径：**/a/b/**/c/**/d 不匹配 a/b/c/d。
      Go 不模仿这个结果，由 TypeScript 处理。

  匹配：先展开花括号，任何一个展开结果匹配就算匹配。把 glob 和路径都按 / 切段，从头到尾逐段对应。
    - "**" 对应零个或多个段，这些段都不能以 . 开头。它是最后一段时至少对应一个段，所以 a/** 不匹配 a。
    - glob 里有两个 "**" 段时，从第二个 "**" 对应的位置到路径末尾，任何名字都不能以 . 开头，glob 里写明了 . 也不行。
      所以 **/a/**/.a、**/src/**/.*、**/src/**/.github/w 不匹配任何路径，**/a/**/{.c,d} 只能匹配到 d。
      第二个 "**" 之前的段不受影响：**/.github/**/w 匹配 .github/x/w。
      只有一个 "**" 时没有这个限制：**/.a 匹配 x/.a，src/**/.* 匹配 src/x/.b。与 globIgnoreCase 无关。
    - 只有一个 word 且不取反的 class（[a]、[a-a]）等同于这个字符的 literal，只有一处例外，见下面的 U+212A。
    - 只有 literal 的段：逐字相等，区分大小写，不受 globIgnoreCase 影响。
    - 其他的段：
      * 首个 piece 是 * ? 或 class（包括取反）时，不匹配以 . 开头的名字。首个 piece 是 literal "." 时可以。
      "*" 对应零个或多个码元，"?" 对应一个 UTF-16 码元，class 对应一个码元。都包括换行。
      所以 ? 不匹配 emoji，?? 匹配；取反的 class 也只对应半个 emoji。
      * globIgnoreCase 为 true 时，literal 只折叠 A-Z 与 a-z。class 先判断字符本身、它的 ASCII 大写或小写是否在集合内，
      再取反。[Z-a] 这类范围里的 _ 等字符照常属于集合。
      * globIgnoreCase 为 true，并且展开花括号之后、段的原文是一个 * 或连续的 ?，后面全是普通字符，且其中没有
      + @ ! ? * [ (，这时文件名里的 U+212A（开尔文符号）等同于 k。其他形式的段里它不等同于 k。
      这里看的是原文：[k] 含有 [，即使它等同于 literal k 也不算。所以 *k、?k、?{k,z} 匹配 U+212A 结尾的名字，
      ?[k]、*[k]、*k[a]、?{[k],z}、a*k、?k? 都不把它当作 k。
      这一条来自 Node 内置匹配器的快速路径。U+212A 的规范化形式不唯一，因此没有样例，两侧各自测试。TypeScript 的在 tests/go-glob.test.ts。
    - 文件名里的反斜杠是普通字符。
  不要用会回溯的正则，也不要逐个尝试 * 的长度：a*a*a*a*b 这类写法会很慢。

七、错误码
  unsupported_glob               glob 不在第六节的子集内。
  unsupported_filename_encoding  读到的任何一个目录里有不是合法 UTF-8 的名字，不论这个条目是否会被排除。
                                 Node 会把它换成 U+FFFD，Go 不能猜测。macOS 建不出这种文件，因此没有样例。
  unsupported_lone_surrogate     params 的任何字符串里有单独的 UTF-16 代理项。
  invalid_request、cancelled、deadline_exceeded、frame_too_large 沿用协议原有的含义。
  判断顺序：invalid_request，unsupported_lone_surrogate，unsupported_glob，然后才读目录。
  取消和超时要在遍历途中生效，不能等扫描结束。
  以上错误都带请求 id，不关闭连接。Go 不返回部分结果。

八、比较规则：解析后逐项比较
  files 和 skippedDirectories 的内容和顺序必须完全相同。没有例外，没有对单个样例的特殊处理。
  空数组是 []，不是 null，也不能省略。result 里不能有其他字段。

九、握手里的修订号
  hello 的 result 增加 revisions 对象，键是业务方法名，值是正整数，内置方法不列。协议版本仍是 1。
  现在是 { "usage.scan": 1, "workspace.scan": 1, "workspace.snapshot": 1 }。某个方法的行为改变时，两侧一起加一。
  客户端在值不相等或没有 revisions 时回退，原因是 method_revision_mismatch。

十、workspace.snapshot，修订号 1
  params、遍历、规则、错误码与 workspace.scan 完全相同，result 多一个字段：
  snapshots  (string | null)[]，与 files 等长、逐项对应。字符串是 "dev:ino:size:mode:nlink:mtimeNs:ctimeNs"，都是十进制整数，
             数值与 Node 的 fs.stat(file, { bigint: true }) 相同。
  每个文件以不跟随软链的方式打开一次，描述符与路径必须是同一个普通文件，否则为 null。上级目录由 TypeScript 复查。
  null 不等于无法读取：TypeScript 会对这些文件自己再检查一次。Windows 上全部为 null，TypeScript 在那里不调用这个方法。
  快照取决于文件系统，写不进样例，由 tests/go-contract.test.ts 与 TypeScript 的快照逐项比较。

重新生成
  在仓库根目录运行：
    node --expose-internals --import tsx tests/fixtures/go-contract/workspace-scan/generate.ts
  要用 Node 内部的匹配器指定大小写规则：Node 26.12 可以，Node 22.23 没有这个接口。只在 macOS 和 Linux 上运行。
  expected 由脚本调用现有 TypeScript 实现得到，不要手工修改。样例和 goError 写在 generate.ts 里。
