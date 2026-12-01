#!/usr/bin/env bash
set -euo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)
harbor_dir="$repo_root/scripts/evals/harbor"
tasks_dir="${BINY_EVAL_TASKS_DIR:-$repo_root/.agent/harbor/tb21-tasks-full/tasks}"
export BINY_EVAL_TASKS_DIR="$tasks_dir"
export BINY_EVAL_AGENT_TIMEOUT_MULTIPLIER="${BINY_EVAL_AGENT_TIMEOUT_MULTIPLIER:-1}"
export BINY_EVAL_FINALIZATION_RESERVE_RATIO="${BINY_EVAL_FINALIZATION_RESERVE_RATIO:-0.15}"

if [[ -n "${BINY_EVAL_KEY_FILE:-}" ]]; then
  if [[ ! -f "$BINY_EVAL_KEY_FILE" ]]; then
    echo "BINY_EVAL_KEY_FILE 指向的文件不存在：$BINY_EVAL_KEY_FILE" >&2
    exit 2
  fi
  set -a
  source "$BINY_EVAL_KEY_FILE"
  set +a
fi

if command -v docker >/dev/null 2>&1; then
  for network in $(docker network ls --format '{{.Name}}' | grep "__env" || true); do
    docker network rm "$network" >/dev/null 2>&1 || true
  done
fi

verifier_env_args=()
if [[ -f "$harbor_dir/verifier-env.sh" ]]; then
  while IFS= read -r line; do
    [[ -z "${line// }" || "$line" == \#* ]] && continue
    verifier_env_args+=(--verifier-env "$line")
  done < <(grep -vE '^\s*(#|$)' "$harbor_dir/verifier-env.sh")
fi

cd "$repo_root"
export PYTHONPATH="$repo_root${PYTHONPATH:+:$PYTHONPATH}"

exec harbor run \
  --jobs-dir "${BINY_EVAL_JOBS_DIR:-/Volumes/T7/biny-evals/jobs}" \
  --path "$tasks_dir" \
  --agent scripts.evals.harbor.biny_agent:BinyAgent \
  --verifier scripts.evals.harbor.fast_verifier:FastVerifier \
  --n-attempts "${BINY_EVAL_ATTEMPTS:-1}" \
  --agent-timeout-multiplier "${BINY_EVAL_AGENT_TIMEOUT_MULTIPLIER:-1}" \
  --agent-setup-timeout-multiplier 6 \
  --verifier-timeout-multiplier 4 \
  --max-retries 0 \
  "${verifier_env_args[@]}" \
  --yes \
  "$@"
