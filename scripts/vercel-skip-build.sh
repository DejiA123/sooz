#!/usr/bin/env bash
# Vercel "Ignored Build Step" (vercel.json → ignoreCommand): exit 0 = skip this deploy, exit 1 = build.
#
# The daily TikTok library refresh (.github/workflows/refresh-christian-tiktoks.yml) commits only the
# library data. The app and the link previews read that file live from GitHub, so rebuilding for it
# gains nothing — and every rebuild is a chance for phones to see a "new version" and open on
# "Updating…" (owner's report). So a push that changes nothing but the library data isn't deployed.
# Anything else (or when we can't tell what changed) is built as normal.

DATA_ONLY=(':(exclude)src/data/christianTikTokLibrary.json' ':(exclude)data/creator-discovery.json')

# The last commit Vercel deployed for this branch (set by Vercel when there is one).
prev="${VERCEL_GIT_PREVIOUS_SHA:-}"
if [ -z "$prev" ]; then
  echo "No previous deployment to compare with: building."
  exit 1
fi

# Vercel clones only the latest few commits; reach further back if the last deploy is older.
if ! git cat-file -e "${prev}^{commit}" 2>/dev/null; then
  git fetch --quiet --deepen=500 origin 2>/dev/null || true
fi
if ! git cat-file -e "${prev}^{commit}" 2>/dev/null; then
  echo "Last deployed commit ${prev} isn't available here: building."
  exit 1
fi

if git diff --quiet "$prev" HEAD -- . "${DATA_ONLY[@]}"; then
  echo "Only the TikTok library data changed since ${prev}: no new app version, skipping this deploy."
  exit 0
fi

echo "The app changed since ${prev}: building."
exit 1
