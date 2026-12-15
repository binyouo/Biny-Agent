# Harbor + Terminal-Bench 2.1

把 Biny 的 headless CLI 接进 Harbor。Terminal-Bench 的 verifier 负责最终评分，Biny 的回答文本不参与判分。

## 前置条件

- 已安装 Harbor：`uv tool install harbor`
- 已启动 Docker Desktop（每道题一个容器）
- 对应模型的 API key 在环境里，或用 `BINY_EVAL_KEY_FILE` 指向一个 chmod 600 的密钥文件

## 目录

| 文件 | 作用 |
| --- | --- |
| `biny_agent.py` | **唯一的 adapter**。Harbor 的 `BaseAgent` 实现，模型无关 |
| `model-presets.json` | 模型/provider 预设表。加模型改这里，不改代码 |
| `run-tb21.sh` | 唯一入口。清 docker 网络池 → 组装 verifier env → 调 `harbor run` |
| `rerun-failures.sh` | 等主批次跑完，把没拿 reward=1 的题单独补跑一批 |
| `verifier-env.sh` | 交给 verifier 的 `KEY=VALUE` 列表（由 `run-tb21.sh` 转成 `--verifier-env`） |
| `classify_job.py` | 按 verifier 的 reward 判分，并单独归类每个任务的执行状态。见[成绩口径](../../../docs/EVALUATION.md#成绩口径) |
| `merge_results.py` | 跨多个 job 合并结果（union / latest） |
| `fast_verifier.py` | 只替换已精确预置的 pytest/uv 引导；保留原测试断言，并单独安装 qemu 用例所需的 `sshpass` |
| `legacy/` | 旧的 zai 专用路径，只为复现历史成绩保留 |

## 跑

```bash
# 预设模型（查 model-presets.json）
BINY_EVAL_KEY_FILE=~/.config/biny/eval-keys/commandcode.env \
  ./run-tb21.sh --job-name biny-dsv41-tb21 --model deepseek-v4.1-flash --n-concurrent 3

# 全新模型：只给环境变量，adapter 一行都不用改
BINY_EVAL_PROVIDER=acme \
BINY_EVAL_BASE_URL=https://api.acme.dev/v1 \
BINY_EVAL_MODEL=acme-ultra-9 \
BINY_EVAL_API_KEY_ENV=ACME_API_KEY \
  ./run-tb21.sh --job-name biny-acme-tb21 --n-concurrent 3
```

补跑（等主批次结束自动触发）：

```bash
nohup ./rerun-failures.sh <主批次pid> <主批次目录> <补跑job名> deepseek-v4.1-flash >/dev/null 2>&1 &
```

## 两条路不要混

- **这条（`biny_agent.py`）**：adapter 在容器外生成 config → 装进容器 → 跑 `biny run`。日常用这条。
- **`legacy/` 那条（`zai_bench.py`）**：zai 专用，模型表写死。只在复现 GLM 5.3 Flash 那批成绩时用。

## 容器网络的坑（吃过三次亏，写下来）

容器里的 DNS 会被宿主 Clash 的 fake-ip 接管（解析到 `fdfe:dcba:9876::/48`），流量绕宿主 TUN 走一圈，
实测单次请求成功率只有 **93~97%**。单次抖动没事，但凡是「要求连续多次成功」的环节都会被放大成整题报废：

| 环节 | 表现 | 对策 |
| --- | --- | --- |
| 装 biny 依赖（上百个请求） | `npm error network` | npm 重试预算 + runtime 缓存（装一次，后续容器直接解压） |
| 模型连续调 API | `Connect Timeout Error` | provider `retry` |
| verifier 现场下 uv | 找不到 Python 或 uvx → pytest 没启动却记 0 分 | 运行时确认预置 pytest 存在后才走离线快路径；其他架构保留任务原 uv 引导并允许 uv 下载 Python。qemu 快路径单独装 `sshpass`，不连带升级 curl |

**还有一条不是网络的**：强杀 harbor 不会清理它建的 `<task>__<hash>__env` docker 网络，
攒十几个就把 Docker 默认地址池耗尽，之后所有 trial 都起不来容器。
`run-tb21.sh` 每次启动前会清一遍。

## 评测限额与配置留档

- `deepseek-v4.1-flash` 预设使用模型支持的 1M context；`BINY_EVAL_CONTEXT_WINDOW` 可显式覆写。
- `BINY_EVAL_MAX_OUTPUT_TOKENS` 可按端点公布的能力显式设置单次输出上限；未设置时沿用原有模型配置和端点默认值。路由分组的成员上限仍可能低于分组公布值，需要在环境预检中核对实际线路。
- Agent 命令默认不另设 `environment.exec` timeout，由 Harbor 的任务 timeout 和 multiplier 控制。只有显式设置 `BINY_AGENT_EXEC_TIMEOUT_SEC` 才会增加一层命令 timeout。
- 通过 `biny run --json` 执行任务；完成、预算用尽或受阻的有效模型终态交给 verifier 检查工作区。模型调用错误、失败、取消、中止和未知终态作为运行异常上报，不能凭退出码为零记为模型得分；Harbor 的硬超时独立生效。
- Harbor 默认每题运行 1 次（`BINY_EVAL_ATTEMPTS` 可覆写）；agent timeout multiplier 默认 1，沿用各任务 `task.toml` 的时限（`BINY_EVAL_AGENT_TIMEOUT_MULTIPLIER` 可覆写）；自动重试保持 0。复测结果独立记录，不并入旧的 pass@1。
- Biny 的软步骤提示和硬步骤上限均为 100,000；工具调用不单独限次，由任务时限控制实际运行长度。
- `classify_job.py` 将官方 verifier Pass@1 与执行状态分开报告：可信 reward=1/0 决定通过/失败，超时仍单独标记；缺少可信 reward 的 trial 不进入分母。`merge_results.py` 也只按 verifier reward 汇总，异常状态另列作诊断。
- 每个 trial 在 `agent/biny-evaluation.json` 保存适配器版本、有效 context、命令 timeout 来源和脱敏后的 Biny 配置。配置保留 `apiKeyEnv` 变量名，endpoint 的 userinfo、query 和 fragment 会被移除。
- 旧 job 没有 `biny-evaluation.json` 时，不能从 Harbor 的 trial config 推断 Biny 实际收到的 `contextWindow`；应标为配置未证实，不与已按模型上限配置的结果直接比较。

## 操作纪律

1. **改完 adapter 先在真容器里验 setup**，再上批次。跳过这步换来的是一个批次全灭。
2. **凡是要 kill harbor，之后清 docker 网络**。
3. **并发不能热改**：`n_concurrent_trials` 改过之后 `job resume` 会拦两道（config 比对 + `lock.json` 指纹）。
   绕过：SIGTERM → 改 `config.json` → 移走 `lock.json` → `harbor job resume -p <job_dir>`。
4. **被自己 bug / 环境打掉的 trial 记录要挪走**（`jobs/_archive/`），别留在主目录里冒充模型失败。

结果和轨迹默认写入 `jobs/`，不要提交到 Git。
