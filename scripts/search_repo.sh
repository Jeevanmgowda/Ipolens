#!/bin/bash
# search_repo.sh - Search codebase with best available tool
#
# Usage: ./scripts/search_repo.sh <pattern> [path] [options]
#
# Examples:
#   ./scripts/search_repo.sh "TODO"
#   ./scripts/search_repo.sh "function.*login" src/
#   ./scripts/search_repo.sh "error" --type ts

set -e

PATTERN="${1:-}"

if [[ -z "$PATTERN" ]]; then
    echo "Usage: search_repo.sh <pattern> [path] [options]"
    echo ""
    echo "Examples:"
    echo "  ./scripts/search_repo.sh 'TODO'"
    echo "  ./scripts/search_repo.sh 'login' src/"
    echo "  ./scripts/search_repo.sh 'error' . --type ts"
    exit 1
fi

shift 1
if [[ $# -gt 0 && "$1" != -* ]]; then
    SEARCH_PATH="$1"
    shift 1
else
    SEARCH_PATH="."
fi
EXTRA_ARGS=("$@")

# Try ripgrep first (fastest)
if command -v rg &> /dev/null; then
    echo "# Using ripgrep" >&2
    rg "${EXTRA_ARGS[@]}" --color=always -e "$PATTERN" "$SEARCH_PATH"
    exit $?
fi

# Fall back to grep
echo "# Using grep (install ripgrep for better performance)" >&2

# Convert common rg options to grep options
add_type_includes() {
    local type_val="$1"
    case "$type_val" in
        ts)
            GREP_ARGS+=("--include=*.ts" "--include=*.tsx" "--include=*.cts" "--include=*.mts")
            ;;
        js|py|go|rs|md)
            GREP_ARGS+=("--include=*.$type_val")
            ;;
        *)
            echo "Error: unsupported --type '$type_val' for grep fallback (supported: ts, js, py, go, rs, md)" >&2
            exit 1
            ;;
    esac
}

GREP_ARGS=()
CASE_FLAG=""
i=0
while [ $i -lt ${#EXTRA_ARGS[@]} ]; do
    arg="${EXTRA_ARGS[$i]}"
    case "$arg" in
        --type|-t)
            i=$((i + 1))
            if [ $i -ge ${#EXTRA_ARGS[@]} ]; then
                echo "Error: $arg requires a file type argument" >&2
                exit 1
            fi
            add_type_includes "${EXTRA_ARGS[$i]}"
            ;;
        --type=*)
            add_type_includes "${arg#--type=}"
            ;;
        --case-sensitive|-s)
            CASE_FLAG=""
            ;;
        --ignore-case|-i)
            CASE_FLAG="-i"
            ;;
        *)
            # Pass through other arguments
            GREP_ARGS+=("$arg")
            ;;
    esac
    i=$((i + 1))
done
if [ -n "$CASE_FLAG" ]; then
    GREP_ARGS+=("$CASE_FLAG")
fi

# Note: grep -E uses POSIX ERE (supports foo|bar), though rg-only features like \d, \w, non-greedy *?, and lookarounds are not supported in grep -E.
status=0
grep -Ern "${GREP_ARGS[@]}" --color=always -e "$PATTERN" "$SEARCH_PATH" || status=$?
if [ "$status" -eq 1 ]; then
    echo "No matches found for: $PATTERN"
    exit 0
elif [ "$status" -ne 0 ]; then
    exit "$status"
fi
