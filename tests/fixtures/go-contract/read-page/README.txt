Read 工具按行分页（read-page）契约样例

固定 src/tools/file/safeFileIo.ts 的 visitBoundUtf8Lines 加上 src/tools/file/readFile.ts 第 110 至 132 行的页组装（不带 hashline）
的行为，供 TypeScript 和 Go 两侧核对。方法名 read.page，修订号 1，开关 goBackend.modules.readPage（默认关，只能由配置文件打开，
没有环境变量入口；TypeScript 侧接入在 src/runtime/goBackend/readPage.ts，Go 侧实现在 server-go/internal/readpage）。
Go 接受的每一个输入，content、lines、hasMore 必须与 TypeScript 完全相同；做不到的输入类别 Go 整类拒绝，由 TypeScript 重算。
TypeScript 会报错的读取 Go 一律拒绝：Go 不产生任何给模型看的报错文字，报错文案只来自 TypeScript 的原有路径。
Go 的拒绝只能比 TypeScript 更保守，不能更宽。Go 只读 params.path 这一个文件，不写任何东西，不打开数据库。
归档引用（.biny/tool-results，按 UTF-16 码元分页）不走这个方法。

一、样例格式
  每个 *.json 是一个样例：{ "name", "file", "path"?, "withoutBase"?, "params", "change"?, "requires"?, "expected", "goError"? }。
  每个样例新建一个临时目录，取它的规范路径（realpath）作为 base，按 file.kind 建出文件：
    regular         base/<name> 是普通文件，内容是 content。name 默认 "file.txt"；有 mode 时建好后 chmod 成这个值（十进制）。
    hard-link       base/target.txt 是普通文件，base/file.txt 是它的硬链接。
    symlink         base/target.txt 是普通文件，base/file.txt 是内容为 "target.txt" 的符号链接。
    parent-symlink  base/real/file.txt 是普通文件，base/dir 是内容为 "real" 的符号链接。
    fifo            base/file.txt 是命名管道。    directory  base/file.txt 是目录。    missing  什么都不建。
  content 是若干段，依次拼接成文件的字节：{ "text" } 按 UTF-8 编码；{ "base64" } 解码；{ "repeat": 段, "count": n } 把里面那一段
  （只能是 text 或 base64）的字节重复 n 次。没有 content 的 kind 不带这个字段。
  请求的 path 是 base + "/" + 样例的 path，原样拼接，不做任何整理。样例的 path 默认 "file.txt"（parent-symlink 默认 "dir/file.txt"）。
  withoutBase 为 true 时请求的 path 就是样例的 path 本身。Go 的测试要保留样例里 path 的原始 JSON 再拼上 base：先解析成 Go 字符串
  会丢掉单独的代理项。params 是 { "startLine", "lineCount" }，原样发送。
  change 是 { "atLine", "action" }：读的途中，在第 atLine 行（从 1 数）被切出来之后、读下一块或做最后一次核对之前，对文件做一个动作：
    append 追加一个字节 "z"；touch 只把访问和修改时间设为 2001-09-09T01:46:40Z；delete 删除；replace 把同样内容的新文件改名换上来。
  这需要在读的途中插入动作，只能在各自的单元测试里核对，对真实的 biny-server 跳过。
  requires 是当前环境要满足的条件，不满足时两侧都跳过：caseInsensitive（文件系统不区分大小写）、normalizationInsensitive
  （NFC 与 NFD 的名字是同一个文件）、unprivileged（不是 root）。
  expected 是 TypeScript 的结果：{ "content", "lines", "hasMore" }；content 的 UTF-8 超过 4096 字节时换成
  { "contentBytes", "contentSha256", "lines", "hasMore" }（UTF-8 字节数和 SHA-256 的十六进制）；TypeScript 报错时是
  { "error": { "code"?, "message" } }，message 里的 base 写成 {base}。
  失败的系统调用是 lstat 或 realpath 时，message 只记到第一个逗号之前（不含系统调用名和路径）：这两个调用同时发出，
  文件在途中被删时哪一个先失败不固定，实测 4000 次里约 10 次是 realpath。
  goError 是原因码，表示 Go 必须以它拒绝。TypeScript 报错的样例都带 goError；TypeScript 成功而 Go 必须拒绝的也带。
  两侧都枚举本目录的 *.json，不要写死清单。目录不存在或没有样例时应失败，不能跳过。

二、params
  path       string，必填。TypeScript 解析并通过权限检查之后的绝对路径（resolveWorkspacePath 的返回值）。
  startLine  必填。第一行的行号，1 至 9007199254740991。
  lineCount  必填。最多返回多少行，1 至 2000。
  两个数字必须写成不带正负号、小数点和指数的十进制整数（TypeScript 用 JSON.stringify 写出来的就是这样）。
  缺少字段、类型不对、为 null、数字的写法或范围不符，都返回 invalid_request。不认识的字段忽略。
  默认值（startLine 1、lineCount 200）由 TypeScript 填好再发，Go 不补。

三、result
  { "content", "lines", "hasMore" }，不能有其他字段。
  content  string。页里各行用一个 LF（U+000A）连接，最后一行后面没有 LF。没有行时是 ""。不带 hashline，不带行号。
  lines    整数，0 至 lineCount。页里的行数。lines 大于 0 时 content 按 LF 切开恰好是 lines 段。
  hasMore  boolean。见第五节。
  endLine、nextStartLine 由 TypeScript 算：lines 为 0 时 endLine = startLine - 1，否则 startLine + lines - 1；hasMore 时 nextStartLine = endLine + 1。

四、分行和解码
  1. 只按字节 0x0A 分行。每个 0x0A 结束一行；最后一个 0x0A 之后还有字节时，这些字节是最后一行（没有 0x0A 结束）。
     空文件没有行。文件以 0x0A 结尾时，它后面没有空行："a\n" 是 1 行，"\n\n" 是 2 行空行。
     0x0D、U+2028、U+2029、U+0085、0x0B、0x0C、0x00 都是行里的普通字符，不分行。
  2. 以 0x0A 结束的行，去掉 0x0A 之后如果以 0x0D 结尾，再去掉这一个 0x0D（"a\r\r\n" 得到 "a\r"）。
     没有 0x0A 结束的最后一行不去 0x0D："one\r" 得到 "one\r"。
  3. 行的字节按 UTF-8 解码。不删除 BOM：开头的 EF BB BF 是这一行的第一个字符 U+FEFF。
     TypeScript 把不合法的 UTF-8 换成 U+FFFD 而不报错（E4 B8 61 得到 1 个 U+FFFD 加 a，ED A0 80 得到 3 个，C0 80 得到 2 个，
     截断在文件末尾的 E4 得到 1 个）。Go 不复现这个替换，见第七节。
  4. 页：行号不小于 startLine 的行依次加入，够 lineCount 行就停。startLine 超过总行数时页是空的，不是错误。

五、访问范围和 hasMore
  “页取满”指页里有 lineCount 行。访问范围是为了得出结果必须读到并校验的字节：
    - 页取满，并且页的最后一行以 0x0A 结束：从文件开头到这个 0x0A（含）。
    - 其他情况（页没取满，或者页的最后一行就是没有 0x0A 结束的文件末行）：整个文件。
  范围内的每一行，包括 startLine 之前跳过的行，都要校验长度和编码（第七节）；范围之外的字节不校验，不论内容是什么：
  页取满之后紧跟着的 FF、超过 1 MiB 的行都不影响结果。
  hasMore：页取满并且页的最后一行以 0x0A 结束时，这个 0x0A 之后文件里至少还有一个字节就是 true（只剩一个截断的 E4 也是 true）；
  其他情况都是 false。实现上要知道 0x0A 之后有没有字节，可以多读，也可以用打开后取到的文件大小。
  fstat 报告的大小与可读内容不一致的文件（例如 /proc、/sys 的属性文件）由 Go 按第八节第 10 条拒绝；
  页提前取满、还没读到文件末尾时，两侧都用同一个「已读位置 < fstat 大小」条件，结果相同。
  以上定义与一次读多少字节无关。TypeScript 按 64 KiB 分块读，实测结果不依赖块的边界（chunk-* 样例）。

六、打开和文件绑定核对
  TypeScript 的做法，Go 照同样的顺序做：
  1. 打开：open(path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)。O_NOFOLLOW 使最后一段是符号链接时打开失败，
     O_NONBLOCK 使命名管道不会卡住。
  2. 绑定核对，用打开的描述符和 path：fstat(描述符)、lstat(path)、realpath(path)。TypeScript 三项同时发出；Go 的先后不限。
     要求全部成立：fstat 的结果是普通文件；lstat 的结果是普通文件、不是符号链接；两者的设备号和 inode 相同；
     realpath 的结果与 path 逐字节相同。realpath 是系统的 realpath：解析每一段的符号链接。macOS 上它返回磁盘上
     实际的大小写和规范化形式，所以大小写或规范化形式与磁盘上不同的 path 不成立；Linux 上它逐段解析符号链接并保留
     非符号链接段的请求写法，在不区分大小写或规范化形式的文件系统上，不同写法也可能与 path 逐字节相同，Go 的
     EvalSymlinks 与被接受的情形一致。父目录是符号链接时 realpath 的结果仍与 path 不同，不成立。不要求链接数为 1，
     硬链接照常读。
     成立时取 fstat 的七项作为快照：设备号、inode、大小、mode、链接数、修改时间和状态改变时间（都到纳秒）。
  3. TypeScript 在开始读之前把第 2 步再做一遍，以第二遍的快照为准；Go 可以只做一遍。
  4. 按位置读（pread），不动描述符的位置。读到 0 字节算文件结束。
  5. 读完（包括页取满而提前停下）之后再做一遍第 2 步，得到新的快照，七项与开始时的快照有任何一项不同就算读的途中文件被改。
     只改时间、mode 不变的 chmod、加了又删掉的硬链接、页之后没读到的字节被改，都会改变其中一项。别的描述符只读不算。
  6. 关闭描述符。任何出口都要关。

七、上限（都按字节，恰好等于不算超）
  文件大小  67108864（64 MiB）。按第六节第 2 步 fstat 的大小判断，大于才拒绝。TypeScript 没有这个上限，这是 Go 一侧的保守拒绝。
            依据：TypeScript 翻到末页要读完整个文件。实测（macOS，文件在缓存里，每行 26 字节，Node 26.12.1 / 22.23.2 的中位数）
            末页用时 16 MiB 约 26 / 25 毫秒，64 MiB 约 106 / 100 毫秒，256 MiB 约 425 / 400 毫秒，与大小成正比；每行 200 字节时
            64 MiB 约 32 / 33 毫秒。首页约 0.15 毫秒，与大小无关。64 MiB 以内最坏的一页在 0.1 秒左右，放得进秒级的请求超时。
  行长      1048576。一行的字节数，不含结束它的 0x0A，含第四节第 2 步去掉之前的 0x0D。范围内任何一行超过就拒绝。
            TypeScript 按解码之后再编码的字节数算，合法 UTF-8 的行两者相同；不合法的行 Go 本来就拒绝。
  页长      1048576。页里各行按第四节第 2 步处理之后的字节数之和（以 0x0A 结束的行不含去掉的那一个 0x0D；没有 0x0A 结束的
            最后一行不去 0x0D，它结尾的 0x0D 计入），加上行与行之间的 LF 数（行数减 1），也就是 content 的 UTF-8 字节数。
            加入一行之后超过就拒绝，即使后面还有行没加入。
  TypeScript 的页上限按格式化之后的行算：hashline 打开时每行前面多出 “行号#哈希:”，所以它的上限算的是加了前缀之后的字节数；
  hashline 关闭时与上面的页长相同。Go 只看到不带 hashline 的行，按上面的页长拒绝：原始的页超了，加了前缀一定超，这样拒绝不会比
  TypeScript 宽。TypeScript 拿到 Go 的结果之后，hashline 打开时还要按格式化之后的字节数再算一遍，超过 1048576 就丢掉 Go 的结果，
  改走原有路径，由它抛出原来的文案（hashline-* 样例的 hashline 字段记着这两种情况）。

八、拒绝规则和原因码
  按下面的顺序判断，取第一个命中的。前四条只看 params，不碰文件系统。
  1. invalid_request             params 不符合第二节。
  2. unsupported_platform        Windows。TypeScript 在 Windows 上不发请求。Go 在 Linux 和 macOS 之外的系统上都以它拒绝。
  3. unsupported_lone_surrogate  path 里有单独的 UTF-16 代理项。按请求的原始 JSON 判断（\ud800 后面没有紧跟 \udc00 至 \udfff 的转义）。
  4. unsupported_path            path 不是规范化的绝对路径：不以 / 开头；有空的段（连续的 /）；有 . 或 .. 段；以 / 结尾（path 就是 "/" 除外）；
                                 含有 U+0000。等价于 TypeScript 的 path.resolve(path) !== path 或含 U+0000。TypeScript 发送前做同样的
                                 判断，不符合就不发。TypeScript 的原有路径接受一部分这样的写法（连续的 /、不经过符号链接的 ..），
                                 Go 不接受，更保守。
  5. unsupported_file_access     打开失败，或者之后任何一次 fstat、lstat、realpath、读文件失败。包括不存在、没有权限、
                                 最后一段是符号链接（ELOOP）、上级不是目录。
  6. unsupported_file_binding    第六节第 2 步的调用都成功，但要求不成立：不是普通文件（目录、命名管道、设备）、父目录是符号链接、
                                 名字的大小写或规范化形式不同、描述符与 path 不是同一个文件。
  7. unsupported_file_size       文件大于 67108864 字节。
  8. 逐行，按行号从小到大，只看访问范围内的行。行号最小的有问题的那一行决定原因；同一行里按 a、b、c 的顺序：
     a. unsupported_line_length    这一行超过行长上限。
     b. unsupported_text_encoding  这一行（去掉 0x0A 之后的全部字节）不是合法的 UTF-8（RFC 3629：最短编码，不含 U+D800 至 U+DFFF，
                                   不超过 U+10FFFF）。跳过的行也算：TypeScript 对跳过的行里的非法字节照常返回结果，Go 拒绝，更保守。
     c. unsupported_page_size      这一行加入页之后超过页长上限。
  9. 读完之后的核对：调用失败是 unsupported_file_access，要求不成立是 unsupported_file_binding，
     快照不同是 unsupported_file_change。
 10. unsupported_file_size（fstat 大小与可读内容不符，与第 7 条共用原因码）：读到文件末尾时已读位置不等于 fstat 的大小；
     已读位置超过 fstat 的大小；或者页提前停下时已读位置恰好等于 fstat 的大小、但还能再读到一个字节。在第 9 条的快照
     核对之后判断，所以读的途中被追加、截断等仍按第 9 条报 unsupported_file_change。页提前取满、还没读到文件末尾且
     已读位置小于 fstat 的大小时不判断（此时 hasMore 与 TypeScript 相同，见第五节）。
  cancelled、deadline_exceeded 可以在任何一步出现，与上面各条的先后不作规定。frame_too_large 沿用协议原有的含义。
  以上错误都带请求 id，不关闭连接。Go 不返回部分结果。

九、帧、取消和超时
  协议按帧传输：4 字节大端长度加 UTF-8 JSON，一帧最多 16777216 字节（16 MiB），没有按行的长度限制。
  请求只有 path 和两个数字。content 最多 1048576 字节，JSON 转义最多把一个字节变成 6 个（U+0000 至 U+001F 写成 \u00XX；
  Go 默认还把 < > & 写成 \u003c 等），所以响应最多约 6 MiB，放得进一帧。万一放不进，服务端对这条请求返回 frame_too_large，
  TypeScript 改走原有路径。
  每个请求都带 deadlineMs。取消和超时要在读的途中生效：打开之前、每次读文件之前、最后一次核对之前和之后都要检查，
  一次读入不超过 65536 字节，所以两次检查之间读入的字节不超过 64 KiB。TypeScript 的原有实现在同样的位置检查，另外每切出一行再查一次。
  取消返回 cancelled，超时返回 deadline_exceeded，都不带结果，描述符已经关闭。调用方自己取消时不回退；超时后由 TypeScript 重读。
  读是只读的，重做没有副作用。

十、比较规则：解析后逐项比较
  content 按 UTF-16 码元逐个比较，不做规范化；lines 和 hasMore 必须相同。不逐字节比较响应。
  expected 是 contentBytes 和 contentSha256 时，比较 content 的 UTF-8 字节数和 SHA-256。带 goError 的样例只核对原因码。

十一、握手里的修订号
  hello 的 revisions 增加 "read.page": 1。行为改变时两侧一起加一；客户端在值不相等时回退，原因是 method_revision_mismatch。

十二、核实范围
  TypeScript 的行为由探针实测，Node 26.12.1 和 Node 22.23.2 的结果逐字节相同，生成的样例也逐字节相同。
  macOS（APFS）上核实过：打开符号链接得到 ELOOP；O_NONBLOCK 打开命名管道不卡住；realpath 返回磁盘上的大小写和规范化形式；
  加了又删掉硬链接会改变状态改变时间；时间到纳秒。Linux 上由 CI 的 Ubuntu 运行器运行 Go 测试和 go-contract
  （不区分大小写、规范化不敏感的样例按 requires 跳过）；只在 Linux 上编译的测试还会读取真实的 /proc、/sys 文件并断言 Go 拒绝。
  Go 侧已核实：macOS 用描述符 F_GETPATH 取磁盘上的名字（硬链接时再核对父目录项），Linux 用 EvalSymlinks 与系统 realpath
  在被接受的情形上一致；Go 判断合法 UTF-8 的函数与 RFC 3629 完全一致，接受的字节序列 Node 解码时一个也不替换；
  encoding/json 解析 path 时会把单独的代理项换成 U+FFFD，判断在解析之前做；startLine 到 9007199254740991 都能表示；
  快照七项在 Go 里的取法在两次核对之间自身稳定。

重新生成
  在仓库根目录运行：node --import tsx tests/fixtures/go-contract/read-page/generate.ts
  expected 由脚本调用现有 TypeScript 实现得到，不要手工修改。输入和 goError 写在 cases-*.ts 里。
  只能在 macOS 上以普通用户运行：部分样例要求文件系统不区分大小写和规范化形式，并且不是 root，条件不满足时脚本报错退出。
