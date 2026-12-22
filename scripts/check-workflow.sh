#!/usr/bin/env bash
set -euo pipefail
export LC_ALL=C

check_branch() {
  local pattern='^(feat|fix|chore|docs)/[a-z0-9]+(-[a-z0-9]+)*$'
  [[ $1 =~ $pattern ]] || {
    echo 'Expected feat/, fix/, chore/ or docs/ and a lowercase, hyphenated topic.' >&2
    return 1
  }
}

check_message() {
  local type=$1 message=$2 title pattern
  title=${message%%$'\n'*}
  pattern="^${type}"'\([a-z0-9]+(-[a-z0-9]+)*\): [^[:space:]].*$'
  [[ $title =~ $pattern ]] || {
    echo "Expected ${type}(scope): summary" >&2
    return 1
  }
  local credit='^[[:space:]]*((co-authored-by|signed-off-by|generated[- ](by|with)|assisted-by|authored-by):?.*(codex|openai|claude|copilot|chatgpt|cursor|agent|bot)|generated (by|with) )'
  if grep -Eiq "$credit" <<< "$message"; then
    echo 'Remove automated attribution from the commit message.' >&2
    return 1
  fi
}

main() {
  local branch base commits sha message
  branch=${1-$(git branch --show-current)}
  base=${2:-origin/master}
  check_branch "$branch"
  base=$(git rev-parse --verify --end-of-options "$base^{commit}")
  commits=$(git rev-list --reverse "$base..HEAD")
  for sha in $commits; do
    message=$(git show -s --format=%B "$sha")
    check_message "${branch%%/*}" "$message" || {
      echo "Invalid commit $sha" >&2
      return 1
    }
  done
  git diff --check "$base...HEAD"
  echo 'Branch, commits and diff passed.'
}

if [[ ${BASH_SOURCE[0]} == "$0" ]]; then
  main "$@"
fi
