#!/bin/sh
set -eu

staged=$(git diff --cached --name-only -- . ':(exclude,icase)*.md' ':(exclude,icase)*.markdown')
[ -n "$staged" ] || exit 0

# Biome selects staged paths but reads the working copy. Leave split edits to verification.
unstaged=$(git diff --name-only --)
if [ -n "$unstaged" ]; then
  echo "Staged check deferred to pre-push: unstaged changes present." >&2
  exit 0
fi

biome=node_modules/@biomejs/biome/bin/biome
if [ -f "$biome" ]; then
  exec node "$biome" check --staged --error-on-warnings --no-errors-on-unmatched
fi
echo "Staged check deferred to pre-push: install workspace dependencies." >&2
