#!/usr/bin/env bash
# A missing run, expired artifact or unavailable API means recheck locally.
# Never download or execute artifacts produced in the PR.
set -euo pipefail

verified() {
  [[ $GITHUB_EVENT_NAME == push && $GITHUB_REF == refs/heads/main ]] || return 1
  local base head tree run
  base=$(git rev-parse --verify HEAD^1) || return 1
  head=$(git rev-parse --verify -q HEAD^2) || return 1
  tree=$(git rev-parse 'HEAD^{tree}') || return 1
  # Multiple commits pushed at once could include other, unchecked changes.
  [[ $base == "$BEFORE" ]] || return 1
  run=$(gh api "repos/$GITHUB_REPOSITORY/actions/workflows/ci.yml/runs?event=pull_request&head_sha=$head&per_page=1" |
    jq -er --arg repo "$GITHUB_REPOSITORY" --arg head "$head" '
      .workflow_runs[0] | select(.head_repository.full_name == $repo and
        .head_sha == $head and .conclusion == "success") | .id') || return 1
  local name="checked-$base-$tree"
  gh api "repos/$GITHUB_REPOSITORY/actions/runs/$run/artifacts?name=$name" |
    jq -e --arg name "$name" 'any(.artifacts[]; .name == $name and .expired == false)' >/dev/null
}

if verified; then
  echo 'The PR checked this merge tree.'
  echo 'verified=true' >> "$GITHUB_OUTPUT"
else
  echo 'Running checks on main.'
  echo 'verified=false' >> "$GITHUB_OUTPUT"
fi
