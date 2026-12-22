#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/check-workflow.sh"

expect_failure() {
  if "$@" 2>/dev/null; then
    echo "Unexpected pass: $*" >&2
    exit 1
  fi
}

for type in feat fix chore docs; do
  check_branch "$type/library-v2"
  check_message "$type" "$type(search): 支持 ISBN 等价查询"
done
for branch in master feature/example fix/ docs/a/b chore/UPPER feat/a--b 'feat/a b'; do
  expect_failure check_branch "$branch"
done
check_message feat $'feat(search): Match equivalent codes\n\nTested with two editions.'
expect_failure check_message feat 'fix(search): Wrong type'
expect_failure check_message feat 'feat: Missing scope'
expect_failure check_message feat 'feat(search):   '
expect_failure check_message feat $'feat(search): Add index\n\nCo-authored-by: Example Agent <bot@example.invalid>'
expect_failure check_message feat $'feat(search): Add index\n\nGenerated with an assistant'
echo 'Convention tests passed.'
