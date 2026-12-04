#!/usr/bin/env bash
# 一课的前三步连着跑：写稿 → 编辑 → 出题。任一步失败就停下，不带着半成品往下走。
set -u
f=${1:-}
[ -n "$f" ] || { echo "usage: run-lesson.sh <课号>"; exit 2; }
here=$(cd "$(dirname "$0")" && pwd)
for step in writer editor quizzer; do
  echo "== $f $step"
  "$here/step.sh" "$f" "$step" || { echo "停在 $step"; exit 1; }
done
echo "OK $f 前三步完成"
