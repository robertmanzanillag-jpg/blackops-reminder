#!/usr/bin/env bash
# Replit workspace sync: brings production-branch changes into THIS workspace with a
# per-file 3-way merge, so edits that exist only in Replit are never overwritten.
#   bash script/replit-sync-from-github.sh            # dry run: report only
#   bash script/replit-sync-from-github.sh --apply    # write clean merges
# Never deletes files, never touches tests/, .env*, secrets or deployment config.
# .replit is not copied either: at the end it lists which of its settings differ, by name and never by value.
set -euo pipefail
REPO="${SYNC_REPO:-https://github.com/robertmanzanillag-jpg/blackops-reminder.git}"
BRANCH="${SYNC_BRANCH:-main}"
BASE="${SYNC_BASE:-aecaff708961f88dcf2f2a5be2774c525270ab00}"
APPLY=0; [ "${1:-}" = "--apply" ] && APPLY=1
git fetch -q "$REPO" "$BRANCH"; THEIRS=$(git rev-parse FETCH_HEAD)
git cat-file -e "$BASE^{commit}" 2>/dev/null || git fetch -q "$REPO" "$BASE"
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
clean=0; merged=0; added=0; same=0; conflicts=(); skipped=()
while IFS=$'\t' read -r status path rest; do
  case "$status" in R*) path="$rest";; esac
  case "$path" in tests/*|*.test.*|.env*|*/.env*|secrets/*|credentials/*|.replit|replit.nix|package.json|package-lock.json) continue;; esac
  if [ "${status:0:1}" = "D" ]; then skipped+=("$path (borrado en GitHub; no se borra aquí)"); continue; fi
  git show "$THEIRS:$path" > "$work/theirs"
  if [ ! -e "$path" ]; then
    [ "$APPLY" = 1 ] && { mkdir -p "$(dirname "$path")"; cp "$work/theirs" "$path"; }
    added=$((added+1)); echo "NUEVO     $path"; continue
  fi
  if cmp -s "$path" "$work/theirs"; then same=$((same+1)); continue; fi
  if git cat-file -e "$BASE:$path" 2>/dev/null; then git show "$BASE:$path" > "$work/base"; else : > "$work/base"; fi
  if cmp -s "$path" "$work/base"; then
    [ "$APPLY" = 1 ] && cp "$work/theirs" "$path"
    clean=$((clean+1)); echo "ACTUALIZA $path"; continue
  fi
  cp "$path" "$work/ours"
  if git merge-file -q -p "$work/ours" "$work/base" "$work/theirs" > "$work/out" 2>/dev/null; then
    [ "$APPLY" = 1 ] && cp "$work/out" "$path"
    merged=$((merged+1)); echo "COMBINA   $path (cambios de Replit + GitHub)"
  else
    conflicts+=("$path")
  fi
done < <(git diff --name-status "$BASE" "$THEIRS" -- server shared client script)
echo "----"
echo "nuevos=$added actualizados=$clean combinados=$merged ya_iguales=$same conflictos=${#conflicts[@]}"
for f in "${conflicts[@]}"; do echo "CONFLICTO (no se tocó): $f"; done
for f in "${skipped[@]}"; do echo "OMITIDO: $f"; done
# Names of the settings of a .replit file, one per line: "[section] NAME <fingerprint>". Values never leave this function.
replit_settings() {
  local section="(inicio)" line name rest
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in
      \#*|"") continue;;
      \[*\]*) section="$line"; continue;;
    esac
    case "$line" in *=*) :;; *) continue;; esac
    name="${line%%=*}"; name="${name//[[:space:]]/}"; rest="${line#*=}"
    [[ "$name" =~ ^[A-Za-z_][A-Za-z0-9_.-]*$ ]] || continue
    printf '%s %s\t%s\n' "$section" "$name" "$(printf '%s' "$rest" | tr -d '[:space:]' | cksum | tr -d ' ')"
  done | sort -u
}
if git show "$THEIRS:.replit" > "$work/replit-theirs" 2>/dev/null; then
  replit_settings < "$work/replit-theirs" > "$work/set-theirs"
  if [ -f .replit ]; then replit_settings < .replit > "$work/set-ours"; else : > "$work/set-ours"; fi
  cut -f1 "$work/set-theirs" | sort -u > "$work/names-theirs"; cut -f1 "$work/set-ours" | sort -u > "$work/names-ours"
  missing=$(comm -23 "$work/names-theirs" "$work/names-ours"); extra=$(comm -13 "$work/names-theirs" "$work/names-ours")
  changed=$(comm -23 "$work/set-theirs" "$work/set-ours" | cut -f1 | sort -u | comm -12 - "$work/names-ours")
  if [ -n "$missing$changed$extra" ]; then
    echo "----"
    echo "ATENCIÓN: .replit no se copia. Estos ajustes hay que ponerlos a mano en Replit, antes de publicar (aquí solo van los nombres):"
    [ -n "$missing" ] && while IFS= read -r row; do echo "FALTA AQUÍ      $row"; done <<< "$missing"
    [ -n "$changed" ] && while IFS= read -r row; do echo "VALOR DISTINTO  $row"; done <<< "$changed"
    [ -n "$extra" ] && while IFS= read -r row; do echo "SOLO EN REPLIT  $row"; done <<< "$extra"
  else echo ".replit: mismos ajustes que en GitHub."; fi
fi
[ "$APPLY" = 1 ] && echo "APLICADO desde $THEIRS" || echo "SIMULACIÓN: nada cambió. Repite con --apply para aplicar."
