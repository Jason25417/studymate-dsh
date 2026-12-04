#!/usr/bin/env bash
# 课件流水线的「跑一步」：把一个课的一步交给一次性的 DSH headless 会话。
#
# 用法：
#   SM_WORKSPACE=~/StudyMate SM_SUBJECT=stat3301 ./step.sh 0011-heaps writer
#   SM_MODEL=gemini:gemini-4-carbon-high ./step.sh 0011-heaps writer
#
# 环境变量：
#   SM_WORKSPACE  学习工作区根（默认 ~/StudyMate）
#   SM_SUBJECT    科目目录名（必填）
#   SM_MODEL      模型规格，交给 dsh 的 provider:model；缺省用当前默认模型
#   SM_PROFILE    DSH 档位（默认 desktop）
#   DRY=1         只打印命令，不执行
#
# 约定（与 docs/课件流水线.md 一致）：
#   · 每步一个全新上下文，只做这一步的事；
#   · 任务文本在 <工作区>/.learning/tools/rewrite/tasks/<课>.<步>.md；
#   · 报告写 <工作区>/.learning/tools/rewrite/log/<课>.<步>.report；
#   · 同一课的同一一步不许并发（目录锁做互斥）。
set -u

f=${1:-}; name=${2:-}
[ -n "$f" ] && [ -n "$name" ] || { echo "usage: step.sh <课号> <writer|editor|quizzer|cont|audit|figs>"; exit 2; }

W=${SM_WORKSPACE:-$HOME/StudyMate}
S=${SM_SUBJECT:-}
[ -n "$S" ] || { echo "缺 SM_SUBJECT（科目目录名，如 stat3301）"; exit 2; }

T=$W/.learning/tools/rewrite
SUB=$W/.learning/subjects/$S
task=$T/tasks/$f.$name.md
[ -f "$task" ] || { echo "没有任务文件 $task"; exit 2; }

mkdir -p "$T/log" || { echo "建不出 $T/log"; exit 1; }
lock=$T/log/$f.$name.lock
mkdir "$lock" 2>/dev/null || { echo "BUSY $f $name 已经在跑（${lock}）；确认没进程在跑再手动删这个空目录"; exit 3; }
trap 'rmdir "$lock" 2>/dev/null' EXIT

mkdir -p "$SUB/.rewrite/draft" "$SUB/.rewrite/edited" "$SUB/.rewrite/failed"
report=$T/log/$f.$name.report
err=$T/log/$f.$name.err

cmd=(dsh --profile "${SM_PROFILE:-desktop}" --add-dir "$W" --permission-mode workspace-write --approval-policy never)
[ -n "${SM_MODEL:-}" ] && cmd+=(--model "$SM_MODEL")
cmd+=(-- "$(cat "$task")")

if [ "${DRY:-0}" = 1 ]; then
  echo "DRY: ${cmd[*]}"
  exit 0
fi

cd "$W" || exit 1
"${cmd[@]}" >"$report" 2>"$err" </dev/null
rc=$?
if [ $rc -eq 0 ]; then
  echo "OK $f $name"
else
  echo "FAIL $f $name rc=${rc}（报告 $report，错误 ${err}）"
fi
exit $rc
