# 会话消息分页的来源行（session-messages）契约

方法名 `session.messages`，修订号 1，开关 `goBackend.modules.sessionMessages`（默认关）。目前只有 `biny session messages` 使用。

Go 读一份会话文件，算出请求的那一页里每条消息由文件的哪几行构成，只返回位置，不返回任何会话文字。TypeScript 用自己的句柄读这些行，照现有规则解析、拼成消息、脱敏、截断。数字写法、键的顺序、UTF-16 长度和脱敏都由 TypeScript 决定。

Go 接受的每一个输入，TypeScript 拼出的整页必须与 `src/session/inspection.ts` 的 `readSessionMessages` 逐字节相同；做不到的输入整份拒绝。TypeScript 会报错的文件 Go 一律拒绝，报错文字只来自 TypeScript。规则没有覆盖到的情形一律拒绝。Go 只读 `params.path` 这一个文件，不写任何东西，不打开数据库。

下文的「摘要契约」指 [session-summary/README.txt](../session-summary/README.txt)。

## 一、请求

| 字段 | 内容 |
| --- | --- |
| `path` `size` `directories` | 与摘要契约第二节完全相同 |
| `offset` | 第一条消息的序号，0 至 9007199254740991 的整数 |
| `limit` | 最多几条，1 至 200 的整数 |
| `fromEnd` | boolean。为 true 时取最后 `limit` 条，忽略 `offset`，但 `offset` 仍要合格 |

全部必填。整数写成不带正负号、小数点和指数的十进制。缺少、为 null、类型、写法或范围不符都是 `invalid_request`。不认识的字段忽略。

## 二、结果

```json
{
  "total": 7,
  "offset": 2,
  "messages": [
    { "kind": "toolCalls", "sources": [{ "line": 4, "offset": 310, "length": 96 }], "omitted": [] }
  ],
  "file": { "dev": "1", "ino": "2", "size": "900", "mtimeNs": "3", "ctimeNs": "4" }
}
```

每个字段都必须有，不能有其他字段。没有元素的数组写成 `[]`，不能是 null。

- `total`：整个会话投影出的消息数。
- `offset`：`fromEnd` 为 true 时是 max(0, total - limit)，否则就是请求的 `offset`，超过 `total` 也原样返回。
- `messages`：从 `offset` 起最多 `limit` 条，按顺序。
- `sources`：位置的写法与摘要契约的 `lastTurnStatus` 相同：`line` 从 1 数，空行也占行号；`offset` 是这一行第一个字节在文件里的偏移；`length` 不含 LF，含它前面的 CR。
- `omitted`：不进消息的部分在 `message.content` 里的序号，从 0 数，递增。只有 `agent` 会有，其余是 `[]`。
- `file`：与摘要契约相同。

| kind | 来源行 |
| --- | --- |
| `user` | 一行 `user_message` |
| `interrupted` | 一行 `turn_interrupted` |
| `agent` | 一行 `agent_message` |
| `assistant` | 一行 `assistant_message` |
| `toolCalls` | 一行或多行 `tool_call`，合成一条，按投影的顺序 |
| `toolResult` | 一行 `tool_result` |

同一行可以属于几条消息：`tool_call` 会在后面的 `toolCalls` 里重复出现（第六节第 6 步），已丢弃的调用的 `tool_result` 也可能成为一条消息（第 5 步）。角色、序号和消息编号由 TypeScript 从来源行得到，不在结果里。

## 三、与 session.summary 的关系

相同：打开和核对（第八节）、分行（第四节）、哪些行合法（第五节）、字段清单 `session-summary/schema/fields.json`、数字的判断、`file`。

不同：

| 项 | session.summary | session.messages |
| --- | --- | --- |
| 嵌套上限 | 9996 层 | **1000 层**，超过就拒绝 |
| 事件数 | 没有上限 | 最多 50000 个 |
| 运行编号、工具配对 | 不检查 | 第五节 |

嵌套上限低，是因为 TypeScript 会把页外的工具结果也转成文字：Node 22 上，页外一个 8000 层的数组就让整页报错。层数的算法相同，根对象是第 1 层。

## 四、拒绝规则和先后

取第一个命中的。

1. 摘要契约第七节第 1 至 9 条，顺序和条件相同，只有 `unsupported_nesting_depth` 的上限是 1000 层。第一节的三个字段和其他参数一起判断。
2. 摘要契约第七节第 10 条：读到的字节少于 `size`、读完之后的核对。读完最后一行就核对，先于下面各条。
3. `unsupported_invalid_history`：第五节的任何一条不成立。
4. `unsupported_open_tool_call`：有调用没有结果（第五节第 5 条）。TypeScript 会合成一个结果，它没有来源行。
5. `unsupported_page_size`：这一页所有 `sources` 合计超过 50000 个。

`cancelled` 和 `deadline_exceeded` 可以在任何一步出现；逐行处理和后面的计算途中都要检查。结果放不进一帧（16 MiB）时返回 `frame_too_large`，同样带请求 id，不关闭连接，不返回部分结果。新增的原因码只有 `unsupported_invalid_history` 和 `unsupported_open_tool_call`，与其他 `unsupported_*` 一样是正常的回复，不算进程失败。错误文字里不能有会话内容。

## 五、历史的检查

下面的「事件」都是通过校验的非空行，按文件里的顺序。重复的键取最后一个。`auditOnly`、`recovered` 为 false 与没有相同。字符串要区分没有和空字符串：「没有」指键不存在，「为空」指两者之一。

1. 事件不超过 50000 个。
2. 有 `runtime` 的事件（没有的跳过）：`eventId` 不重复；从第二个起，`eventSeq` 恰好是前一个加 1。第一个可以从任何值开始。`eventSeq` 取舍入后的整数值。
3. `tool_call` 和 `tool_result` 不是 `auditOnly` 时，`toolCallId` 不为空。
4. 工具配对。先把没有 `runtime`、`toolCallId` 不为空的 `tool_call`（包括 `auditOnly`）按编号登记，同一编号取第一个，记下 `tool`。没有任何事件带 `runtime` 时这一条不检查。然后依次看有 `runtime` 的事件，包括 `auditOnly`：
   - `tool_call`，`toolCallId` 不为空：这个编号已经被另一个有 `runtime` 的调用登记过就不成立；否则登记，覆盖没有 `runtime` 的那一个，记下 `tool` 和 `runtime.turnId`，操作编号清空。
   - `tool_execution`：必须登记过；`tool` 相同；登记的 `turnId` 有值时与本行的 `runtime.turnId` 相同（本行没有也算不同）；登记的操作编号有值时与 `operationId` 相同。然后把操作编号记成它。
   - `tool_result`，`toolCallId` 不为空：必须登记过；`tool` 相同；这个编号之前没有过有 `runtime` 的结果；两边的操作编号都有值时必须相同。本行有 `operationId` 就记下。
   操作编号是空字符串也算有值。
5. 每次调用的结局。按编号建账，依次看每个事件：
   - `agent_message` 的助手消息：每个 `toolCall` 部分的 `id` 不能是空字符串；没有账就建。工具结果消息：有账就标为已有结果。
   - `tool_call`：不是 `auditOnly` 时，没有账就建。
   - `tool_execution`：`toolCallId` 不能是空字符串。有 `change` 时这个编号必须已经有账，`state` 必须是 `side_effect_committed`，并且这笔账之前没有过 `change`。没有账就建。账已经「有经过」时，它的操作编号必须与 `operationId` 相同，没有操作编号也算不同。然后记下 `operationId`，标为「有经过」。
   - `tool_result`，包括 `auditOnly`：`toolCallId` 不为空并且有账时，标为已有结果；`executionStatus` 是 `cancelled`、`result` 是对象并且它的 `status` 是字符串 `skipped` 时，再标为「已丢弃」和「有经过」。
   全部看完后，有任何一笔账没有结果就是 `unsupported_open_tool_call`。

第 5 条有两处比 TypeScript 严，TypeScript 可能接受：同一次调用有两处内容相同的 `change`；丢弃之后第一次出现的 `tool_execution` 恰好用了 TypeScript 的默认操作编号。

## 六、投影

只依赖事件的这些内容：`type`、`runtime.runId`、`messageId`、`parentMessageId`、`slotId`、`auditOnly`、`toolCallId`、`tool`、`recovered`、有没有 `importSource`、`content` 是否为空、`reasoningBlocks`、`agent_message` 的角色和各部分的 `type`、`id`、`name`。检查点、`contextState`、用量和时间不影响结果。

**第 1 步，已恢复的结果归位。** 已恢复的结果是 `recovered` 为 true 的 `tool_result`。没有时顺序不变。有时先全部取出，剩下的叫基本序列；其中 `auditOnly` 的直接丢掉。从基本序列的末尾往前走，`next` 起初是末尾：
- `tool_call`（包括 `auditOnly`）：它的编号还没有位置时，位置是 `next`。
- 助手的 `agent_message`：每个 `toolCall` 部分的编号还没有位置时，位置是 `next`；然后 `next` 是这个事件。工具结果的 `agent_message` 不改 `next`。
- 不是 `auditOnly` 的 `user_message` 和 `assistant_message`：`next` 是这个事件。

每个取出的结果插到它的编号的位置之前，没有位置的放到最后；同一个位置按文件里的先后。以下各步都用排好的序列。

**第 2 步，当前分支。** 节点是 `messageId` 不为空的 `agent_message`，和不是 `auditOnly` 的 `user_message`。父节点是 `parentMessageId`；槽是 `slotId`，没有时是 `messageId`，空字符串照用。没有节点时保留全部事件，跳过第 3 步。编号重复时，按编号查到的是最后一个节点。

从一个节点往上走的路径：依次加入编号，再按父节点的编号查下一个；没有父节点、查不到或者遇到已经走过的编号就停。

选择来自 `message_version_selected`：每个槽取最后一次的 `messageId`，槽按最后一次选择的先后排列。没有选择时，当前分支是最后一个节点的路径。有选择时：
1. 得到目标集合。起初是选中的全部编号。下面三条都成立时才收窄：每个选择的槽都等于选中节点的槽（查不到节点时用编号本身比较）；没有重复编号、选中的编号都有节点；没有环。收窄：从最后一个选择往前看，第一个留下并作为最深的；之后的是最深节点的后代（或它自己）时留下并成为最深的，是它的祖先时留下，否则去掉。
2. 每个编号的计数是它的路径上有几个不同的编号在目标集合里。有环时，走进环的路径包括整个环。
3. 从最后一个节点往前，第一个计数等于目标集合大小的节点是叶子；没有就取最后一个节点。当前分支是叶子的路径。

**第 3 步，保留的事件。** 设当前运行是当前分支上的节点的 `runtime.runId` 的集合（重复编号的节点都算）。
- `message_version_selected`：保留。
- `user_message`（包括 `auditOnly`）和 `agent_message`：没有 `messageId`，或者它在当前分支上。空字符串不在任何分支上。
- `assistant_message` 和 `message_metadata` 有 `messageId` 时：它不是任何节点的编号，或者在当前分支上。
- 其余，包括没有 `messageId` 的 `assistant_message`：没有 `runtime.runId`，或者当前运行是空的，或者在当前运行里。

**第 4 步，尾批次。** 依次看排好的全部事件（不只是保留的），记住前沿和它之后的调用：
- 不是 `auditOnly` 的 `user_message`、任何 `turn_interrupted`：先结算，再清空前沿和调用。
- 助手的 `agent_message`：它成为前沿，清空调用，不结算。
- 有前沿时，`tool_call` 不是 `auditOnly`、没有 `importSource`：加入调用。

最后再结算一次。结算：前沿是保留的事件、并且有 `toolCall` 部分时，调用里保留的那些属于尾批次。保留的事件里没有助手的 `agent_message` 时，不会有尾批次。

**第 5 步，补出 canonical 结果。** 只在保留的事件里进行。已有结果的编号起初是所有工具结果 `agent_message` 的 `toolCallId`。对每个助手的 `agent_message`，依次看它的 `toolCall` 部分：编号还没有结果时，找这个编号最后一个不是 `auditOnly` 的 `tool_result`；有并且 `tool` 等于部分的 `name` 时，在这个 `agent_message` 之后（按部分的先后）放一个补出的结果，来源是那一行 `tool_result`，并把编号记为已有结果。

**第 6 步，逐个得到消息。** 「canonical 调用」是保留的助手 `agent_message` 里的全部 `toolCall` 编号，「canonical 结果」是第 5 步之后已有结果的编号。「已丢弃」来自第五节第 5 条。状态：待输出的调用、它们是否已输出、等结果的编号、是否在 canonical 回合里、尾批次编号。
- 输出调用：有待输出的调用并且没有输出过时，加一条 `toolCalls`，来源是全部待输出的调用，标为已输出。
- 清空调用：待输出的调用和等结果的编号清空，标为没有输出过。

依次处理保留的事件和补出的结果：
- 补出的结果：输出调用，清空调用，加一条 `toolResult`；进入 canonical 回合。已丢弃的也照加。
- `auditOnly` 的 `user_message`、`assistant_message`、`tool_call`、`tool_result`：跳过，不输出调用。
- `user_message`、`turn_interrupted`：输出调用，清空调用，加一条 `user` 或 `interrupted`；离开 canonical 回合，清空尾批次编号。
- `agent_message`：输出调用，清空调用。助手消息去掉已丢弃的 `toolCall` 部分，序号写进 `omitted`；一个部分都不剩（包括本来就没有）时不加消息，否则加一条 `agent`。工具结果消息总是加，`content` 是空的也加。然后进入 canonical 回合。
- `assistant_message`：在 canonical 回合里就跳过，不输出调用。否则输出调用，清空调用；`content` 不为空，或者有一个 `reasoningBlocks` 的 `text` 不为空并且有 `providerOptions` 时，加一条 `assistant`。
- `tool_call`：已丢弃或者是 canonical 调用时跳过。在 canonical 回合里、没有 `importSource`、不属于尾批次时，只把编号加入等结果的。否则：属于尾批次时记下尾批次编号；调用已输出过并且没有等结果的编号时清空调用；加入待输出的调用和等结果的编号，标为没有输出过。所以结果还没到又来了新调用时，前面的调用会再出现一次。
- `tool_result`：已丢弃或者是 canonical 结果时跳过。在 canonical 回合里、不是已恢复的、没有 `importSource`、编号不是尾批次编号时跳过。否则输出调用，加一条 `toolResult`，从等结果的编号里去掉它。
- 其余事件：输出调用。

最后输出调用。

`toolCalls` 的来源会一条比一条长，不要为每条消息各存一份；只有页内的需要写出来。

## 七、样例

本目录的每个 `*.json` 是一个样例，两侧都枚举，不写死清单；没有样例时应失败。

- `name`、`file`、`content`、`params`、`change`、`requires`、`goError`：与摘要契约第一节相同，没有 `variants`。
- `lines`：字符串数组，代替 `content`：文件是每一项加 LF 依次拼接。
- 请求默认是摘要契约的请求加 `"offset": 0, "limit": 200, "fromEnd": false`，`params` 可以覆盖。
- `expected`：第二节的结果，没有 `file`。
- `output`：同一页 `--full` 的 JSON 原文，UTF-8 超过 4096 字节时换成 `{ "bytes", "sha256" }`。只供 TypeScript 核对，Go 不看。
- `error`：TypeScript 报错的文字，Go 不看。
- `change` 样例只能在 Go 的单元测试里核对，它的 `expected` 是没有改动时的结果。

比较时解析后逐项比较；带 `goError` 的只核对原因码；`file` 与测试自己 fstat 的结果比较。

读文件和逐行的完整样例在 `session-summary/`，本目录每一类只放几个，确认这个方法走的是同一套规则。两侧共用实现时，摘要的样例必须继续通过。

## 八、采用的条件

TypeScript 每次读取最多问一次，问之前和采用之后各核对一次自己的句柄，期间文件变了就丢掉结果。下面任何一项不符也丢掉，记为 `invalid_result`，从头走原来的路径：结果的形状；`file` 与句柄的 fstat 不同；`offset` 或消息条数与 `total` 和请求不符；来源行不是恰好一整行；事件与 `kind` 不符；`omitted` 指的不是 `toolCall` 部分；拼出的消息是空的。

## 九、修订号

下面任何一项改变时，两侧的修订号一起加一，同时改样例和本文件：

- 请求、结果、拒绝码或它们的先后；
- 哪些行合法（摘要契约的字段清单和校验函数）；
- 第五节和第六节的任何规则，也就是 `src/session/replay.ts`、`messageTree.ts` 和 `validateRuntimeEventStream` 里相应函数的行为。

`schema/sources.json` 是这些函数的源码哈希，注释和空白不算，只供 TypeScript 核对。源码改了而行为没变时，重新生成就行，不加修订号。由来源行拼消息的函数只在 TypeScript 里，改它们不必加。

## 十、重新生成

在仓库根目录以普通用户运行：

```bash
node --import tsx tests/fixtures/go-contract/session-messages/generate.ts
```

`expected`、`output` 和 `error` 由脚本得到，不要手工修改。Node 22.23.2 和 Node 26.12.1 生成的文件逐字节相同。
