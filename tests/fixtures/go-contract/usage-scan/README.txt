用量扫描（usage-scan）契约样例

固定 src/session/usageScan.ts 中 scanUsageContributions 的行为，供 TypeScript 和 Go 两侧核对。

格式
  每个 *.json 是一个样例：{ "name", "input", "expected", "goError"? }，name 与文件名相同。
  input 是会话 JSONL 文件的完整字节，二选一：
    { "text": "..." }    按 UTF-8 编码得到字节
    { "base64": "..." }  解码得到字节，只用于不是合法 UTF-8 的输入
  expected 是返回值：{ "contributions": [{ "eventId"?: string, "usage": object[] }], "invalidLines": number }
  goError 是错误码字符串，只出现在 Go 不能给出相同结果的样例里。这时 expected 仍是 TypeScript 的结果，
  Go 的纯函数和 usage.scan 方法都必须返回这个错误码，不能返回结果。
  没有外部夹具文件，也没有取决于机器、时区或当前时间的值。

读取
  两侧都枚举本目录的 *.json，不要写死清单。
  TypeScript：new URL("./fixtures/go-contract/usage-scan/", import.meta.url)（从 tests/*.test.ts 出发）。
  Go：go test 的工作目录是被测包目录，用相对路径定位。例如 server-go/internal/<包> 中为
      ../../../tests/fixtures/go-contract/usage-scan。目录不存在或没有样例时应失败，不能跳过。

比较规则：解析后深比较，不逐字节比较
  理由：两侧对同一个值的合法写法不同。JavaScript 把整数样式的键排在最前，Go 的 map 按字母排序；
  Go 默认把 < > & 写成 \u003c 等转义；同一个数字也可能写成 1e+21 或 1000000000000000000000。
  调用方只使用解析后的值。
  - 对象键的顺序不参与比较，键名区分大小写。数组顺序参与比较。
  - 数字按 IEEE 754 双精度比较，1、1.0、1e0 相等。超出安全整数的值按双精度舍入，不保留原文。
  - 缺省与 null 不同。没有 eventId 时省略该键；usage 内原有的 null 保留，缺少的字段不补。
  - 空列表是 []，不是 null。
  TypeScript 比较时忽略值为 undefined 的键，因为没有 eventId 时它的返回值带有这样的键。
  有的样例嵌套近万层，比较和序列化都不能递归：assert.deepEqual 和 JSON.stringify 会栈溢出。
  Go 把输出序列化后与 expected 都解析为 any，再用 reflect.DeepEqual。带 goError 的样例只核对错误码。

Go 侧容易不同的地方
  - usage 是原样透传的对象，不校验，也不丢弃未知字段。
  - encoding/json 的结构体字段匹配不区分大小写（key-case）。
  - 先按字节查找 "usage": 和 Usage": 再解析整行，冒号前有空格或键名带转义时不会选中该行（marker-must-match-bytes）。
  - 重复的键取最后一个，并且整体替换，不合并对象（duplicate-json-keys）。
  - 不合法的 UTF-8 按 WHATWG 规则替换：截断的多字节序列整体变成一个 U+FFFD，Go 默认每个字节一个（invalid-utf8）。
  - 同名事件不在这里去重，由调用方跨文件去重（duplicate-events-are-kept）。

Go 必须拒绝的输入
  Go 对整个文件返回错误码，不返回部分结果。调用方随后用 TypeScript 重新扫描这个文件，用户看到的结果不变。
  - unsupported_lone_surrogate：单独的 UTF-16 代理项，例如 \ud800 后面没有低位代理项。Go 字符串不能保存它，
    会换成 U+FFFD。这会影响用户看到的内容：不同的 eventId 可能变得相同，biny usage 去重后少算调用次数和 token；
    不同的 promptEpochId 也可能合并成一项（lone-surrogate*）。
    判断时要按 JSON 转义规则逐个读取，不能搜索字符串。会话原文是两个反斜杠加 ud800 时，它是一个反斜杠和普通文字，
    必须正常返回（escaped-backslash-before-ud800）；三个反斜杠加 ud800 时仍是单独的代理项
    （lone-surrogate-after-escaped-backslash）。
  - unsupported_nesting_depth：一行的嵌套超过 9996 层，行本身的对象算第 1 层。encoding/json 解析和编码的上限都是
    10000 层，usage 里的内容放进响应后会再深 4 层，所以上限要少 4（usage-nesting-at-go-limit、usage-nesting-over-go-limit）。
    JavaScript 能解析更深的内容，把这一行算作损坏会漏掉它的用量（deeply-nested-other-field）。
    代价：上限按整行计算，不区分字段。整行深 9997 到 10000 层、但深处在别的字段里的内容不进入响应，Go 本来能处理，
    现在也会拒绝并改用 TypeScript（other-field-nesting-over-go-limit）。

没有样例的输入
  1e999 和 -0：JavaScript 得到 Infinity 和 -0，JSON 无法表示，生成脚本遇到时会报错。

重新生成
  在仓库根目录运行：node --import tsx tests/fixtures/go-contract/usage-scan/generate.ts
  expected 由脚本调用现有 TypeScript 实现得到，不要手工修改。goError 写在 generate.ts 的 goErrors 里，
  重新生成时照样写入；不要只改 *.json。行为有意改变时重新生成，并检查差异。
