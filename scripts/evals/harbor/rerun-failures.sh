#!/usr/bin/env bash
set -euo pipefail

main_pid=$1
main_job=$2
rerun_name=$3
model=$4
shift 4

if [[ -z "${BINY_EVAL_KEY_FILE:-}" && -z "${COMMANDCODE_API_KEY:-}" && -z "${ZAI_API_KEY:-}" ]]; then
  echo "[$(date '+%F %T')] 没有密钥环境（BINY_EVAL_KEY_FILE / COMMANDCODE_API_KEY），补跑必然全挂，退出。" >&2
  exit 2
fi
export BINY_EVAL_KEY_FILE

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)
log_file="$(dirname "$main_job")/${rerun_name}.log"

exec >>"$log_file" 2>&1
echo "[$(date '+%F %T')] 等待主批次 pid=${main_pid} 结束"
while kill -0 "$main_pid" 2>/dev/null; do
  sleep 60
done
echo "[$(date '+%F %T')] 主批次已退出，开始统计未通过的题目"

history="${BINY_EVAL_HISTORY:-$main_job}"
IFS=':' read -r -a history_dirs <<< "$history"
tasks=$(python3 "$repo_root/scripts/evals/harbor/retry_scope.py" "${history_dirs[@]}" "$main_job")

if [[ -z "${tasks//[$'\n' ]/}" ]]; then
  echo "[$(date '+%F %T')] 没有未通过的题目，跳过补跑"
  exit 0
fi

echo "[$(date '+%F %T')] 补跑清单："
echo "$tasks" | sed 's/^/  - /'

args=()
while IFS= read -r name; do
  [[ -n "$name" ]] && args+=(--include-task-name "$name")
done <<<"$tasks"

echo "[$(date '+%F %T')] 启动补跑批次 ${rerun_name}（${#args[@]} 个过滤条件）"
"$repo_root/scripts/evals/harbor/run-tb21.sh" \
  --job-name "$rerun_name" \
  --model "$model" \
  --n-concurrent "${RERUN_CONCURRENCY:-3}" \
  "${args[@]}" \
  "$@"
echo "[$(date '+%F %T')] 补跑批次结束"
