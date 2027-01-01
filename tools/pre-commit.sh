#!/bin/sh
set -eu

staged=$(git diff --cached --name-only -- . ':(exclude,icase)*.md' ':(exclude,icase)*.markdown')
[ -n "$staged" ] || exit 0

# Biome selects staged paths but reads the working copy. Leave split edits to verification.
unstaged=$(git diff --name-only --)
[ -z "$unstaged" ] || exit 0

biome=node_modules/@biomejs/biome/bin/biome
if [ -f "$biome" ]; then
  exec node "$biome" check --staged --error-on-warnings --no-errors-on-unmatched
fi
