#!/usr/bin/env bash
set -u

DEFAULT_IDENTITIES='copilot,claude,anthropic,openai,chatgpt,gpt,gemini,codex,cursor,windsurf,codeium,aider,devin,coderabbit,coderabbitai,sweep,tabnine,amazon q,ai-assistant'
IDENTITIES="${AI_IDENTITIES-$DEFAULT_IDENTITIES}"
DEFAULT_ALLOWED='juv-dev,Jesus Ugaz,jesusugazv@gmail.com,juv-dev@users.noreply.github.com'
ALLOWED="${ALLOWED_TRAILER_IDENTITIES:-$DEFAULT_ALLOWED}"
BASE_SHA="${BASE_SHA:-}"
SUMMARY="${GITHUB_STEP_SUMMARY:-/dev/null}"

normalize_list() {
  printf '%s' "$1" | tr '\r\n' ',,'
}
IDENTITIES=$(normalize_list "$IDENTITIES")
ALLOWED=$(normalize_list "$ALLOWED")

if [ -z "$BASE_SHA" ]; then
  echo "::notice::No base sha (not a pull request): commit attribution check skipped."
  exit 0
fi

ALT=""
IFS=',' read -r -a RAW <<< "$IDENTITIES"
for item in "${RAW[@]}"; do
  item="${item#"${item%%[![:space:]]*}"}"
  item="${item%"${item##*[![:space:]]}"}"
  [ -n "$item" ] || continue
  esc=$(printf '%s' "$item" | sed -e 's/[][\.*^$(){}?+|\\/]/\\&/g')
  ALT="${ALT:+$ALT|}$esc"
done
IDENT_RE=""
if [ -n "$ALT" ]; then
  IDENT_RE='(^|[^[:alnum:]])('"$ALT"')([^[:alnum:]]|$)'
else
  echo "::notice::Empty AI identity list: AI deny-list matching disabled, trailer allow-list still enforced."
fi
TRAILER_RE='^[[:space:]]*(co-authored-by|signed-off-by)[[:space:]]*:'
GENERATED_RE='(^|[^[:alnum:]])generated[[:space:]-]+(by|with)([^[:alnum:]]|$)'

is_ai() {
  [ -n "$IDENT_RE" ] || return 1
  printf '%s' "$1" | grep -Eiq -- "$IDENT_RE"
}

trim() {
  local v="$1"
  v="${v#"${v%%[![:space:]]*}"}"
  printf '%s' "${v%"${v##*[![:space:]]}"}"
}

ALLOWED_NAMES=()
ALLOWED_EMAILS=()
IFS=',' read -r -a ALLOWED_RAW <<< "$ALLOWED"
for item in "${ALLOWED_RAW[@]}"; do
  item=$(trim "$item")
  [ -n "$item" ] || continue
  item="${item,,}"
  case "$item" in
    *@*) ALLOWED_EMAILS+=("$item") ;;
    *) ALLOWED_NAMES+=("$item") ;;
  esac
done

if [ "${#ALLOWED_NAMES[@]}" -eq 0 ] && [ "${#ALLOWED_EMAILS[@]}" -eq 0 ]; then
  echo "::error::allowed-trailer-identities has no usable entries after normalization; refusing to run with an empty allow-list."
  exit 1
fi

trailer_allowed() {
  local value name email entry
  value=$(trim "${1#*:}")
  is_ai "$value" && return 1
  if [[ "$value" =~ ^(.*)\<([^\>]*)\>$ ]]; then
    name=$(trim "${BASH_REMATCH[1]}")
    email=$(trim "${BASH_REMATCH[2]}")
  else
    name="$value"
    email=""
  fi
  name="${name,,}"
  email="${email,,}"
  for entry in "${ALLOWED_NAMES[@]+"${ALLOWED_NAMES[@]}"}"; do
    [ -n "$name" ] && [ "$name" = "$entry" ] && return 0
  done
  for entry in "${ALLOWED_EMAILS[@]+"${ALLOWED_EMAILS[@]}"}"; do
    [ -n "$email" ] || continue
    [ "$email" = "$entry" ] && return 0
    [[ "$email" =~ ^[0-9]+\+(.+)$ ]] && [ "${BASH_REMATCH[1]}" = "$entry" ] && return 0
  done
  return 1
}

FINDINGS=""
IDENTITY_FINDING=0
add_finding() {
  FINDINGS="${FINDINGS}${1}"$'\n'
}

scan_text() {
  local label="$1" text="$2" line
  while IFS= read -r line; do
    line="${line%$'\r'}"
    if printf '%s' "$line" | grep -Eiq -- "$TRAILER_RE"; then
      trailer_allowed "$line" || add_finding "$label: $line (trailer not in allow-list)"
    elif printf '%s' "$line" | grep -Eiq -- "$GENERATED_RE" && is_ai "$line"; then
      add_finding "$label: $line"
    fi
  done <<< "$text"
}

if ! git rev-parse --verify --quiet "${BASE_SHA}^{commit}" >/dev/null; then
  echo "::error::could not read the commit range: base sha $BASE_SHA is not available in the checkout (use fetch-depth 0)."
  exit 1
fi

LOG_FILE=$(mktemp) || { echo "::error::could not read the commit range (mktemp failed)."; exit 1; }
trap 'rm -f "$LOG_FILE"' EXIT

if ! git log --no-merges -z --format='%H%x1f%an%x1f%ae%x1f%cn%x1f%ce%x1f%B' "${BASE_SHA}..HEAD" > "$LOG_FILE"; then
  echo "::error::could not read the commit range ${BASE_SHA}..HEAD (git log failed); attribution not verified."
  exit 1
fi

COUNT=0
while IFS= read -r -d '' record; do
  [ -n "$record" ] || continue
  COUNT=$((COUNT + 1))
  sha="${record%%$'\x1f'*}"; rest="${record#*$'\x1f'}"
  an="${rest%%$'\x1f'*}"; rest="${rest#*$'\x1f'}"
  ae="${rest%%$'\x1f'*}"; rest="${rest#*$'\x1f'}"
  cn="${rest%%$'\x1f'*}"; rest="${rest#*$'\x1f'}"
  ce="${rest%%$'\x1f'*}"; body="${rest#*$'\x1f'}"
  short="${sha:0:7}"
  is_ai "$an" && { add_finding "$short: author name '$an'"; IDENTITY_FINDING=1; }
  is_ai "$ae" && { add_finding "$short: author email '$ae'"; IDENTITY_FINDING=1; }
  is_ai "$cn" && { add_finding "$short: committer name '$cn'"; IDENTITY_FINDING=1; }
  is_ai "$ce" && { add_finding "$short: committer email '$ce'"; IDENTITY_FINDING=1; }
  scan_text "$short" "$body"
done < "$LOG_FILE"

scan_text "PR title" "${PR_TITLE:-}"
scan_text "PR body" "${PR_BODY:-}"

if [ -z "$FINDINGS" ]; then
  echo "Commit attribution: OK ($COUNT commits checked)."
  exit 0
fi

echo "::error::AI attribution found. Only allow-listed identities may appear in Co-authored-by or Signed-off-by, and no AI may be author, committer or generator."
printf '%s' "$FINDINGS" | while IFS= read -r f; do echo "  $f"; done
{
  echo "## AI attribution detected"
  echo ""
  echo '```'
  printf '%s' "$FINDINGS"
  echo '```'
  echo ""
  echo "Fix: remove the trailer or identity (the only allowed Co-authored-by and Signed-off-by identities are: $ALLOWED). For the last commit run \`git commit --amend\`; for older commits run \`git rebase -i $BASE_SHA\`, mark only the offending commits \`reword\`, delete the offending lines and force-push the branch. For the PR title or body, edit them on GitHub."
  if [ "$IDENTITY_FINDING" = 1 ]; then
    echo ""
    echo "Author or committer identity: \`git commit --amend\` keeps the author, so it does not fix an author finding. After confirming your git user.name and user.email are correct, for an author finding run \`git commit --amend --reset-author --no-edit\` on the last commit; for several commits run \`git rebase -i $BASE_SHA\`, mark only the offending commits \`edit\`, and on each stop run \`git commit --amend --reset-author --no-edit\` then \`git rebase --continue\`, then force-push the branch. For a committer-only finding do not use --reset-author (it rewrites the author, which was fine): a plain \`git commit --amend --no-edit\` refreshes the committer from your git config."
  fi
} >> "$SUMMARY"
echo "How to fix: git commit --amend (last commit) or git rebase -i $BASE_SHA with 'reword' on the offending commits only to remove the offending lines; edit the PR title/body on GitHub."
if [ "$IDENTITY_FINDING" = 1 ]; then
  echo "Author/committer finding: after confirming git user.name and user.email, for an author finding run 'git commit --amend --reset-author --no-edit' (last commit) or git rebase -i $BASE_SHA marking only the offending commits 'edit' and running that amend on each; for a committer-only finding use a plain 'git commit --amend --no-edit' (no --reset-author); a plain --amend keeps the author."
fi
exit 1
