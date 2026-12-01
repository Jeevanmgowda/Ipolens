#!/bin/bash
# GSD Subagent Validation Script
# Validates all subagent definitions in .agents/agents/

error_count=0
agents_checked=0

echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
echo " GSD ► VALIDATING SUBAGENTS"
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
echo ""

if [ ! -d ".agents/agents" ]; then
    echo "❌ Missing .agents/agents/ directory"
    exit 1
fi

for agent_file in .agents/agents/*.md; do
    [ -e "$agent_file" ] || continue
    ((agents_checked++))
    agent_name=$(basename "$agent_file" .md)
    has_errors=false

    # Extract opening frontmatter block (normalizing CRLF to LF)
    frontmatter=$(awk '{sub(/\r$/, "")} NR==1 && /^---[[:space:]]*$/ {in_fm=1; next} in_fm && /^---[[:space:]]*$/ {closed=1; exit} in_fm {print} END {if (!closed) exit 1}' "$agent_file" 2>/dev/null) || frontmatter=""
    if [ -z "$frontmatter" ]; then
        echo "❌ $agent_name: Missing or unclosed frontmatter"
        ((error_count++))
        has_errors=true
    fi

    # Check required fields
    for field in "name" "description" "subagent"; do
        if ! printf '%s\n' "$frontmatter" | grep -q "^$field:"; then
            echo "❌ $agent_name: Missing $field in frontmatter"
            ((error_count++))
            has_errors=true
        fi
    done

    # name must match filename (invoke_subagent targets the name field)
    declared_name=$(printf '%s\n' "$frontmatter" | awk '
        /^name:/ {
            val = $0
            sub(/^name:[[:space:]]*/, "", val)
            gsub(/^[[:space:]]+|[[:space:]]+$/, "", val)
            if (val ~ /^".*"([[:space:]]*#.*)?$/) {
                sub(/^"/, "", val)
                sub(/"([[:space:]]*#.*)?$/, "", val)
            } else if (val ~ /^'\''.*'\''([[:space:]]*#.*)?$/) {
                sub(/^'\''/, "", val)
                sub(/'\''([[:space:]]*#.*)?$/, "", val)
            } else {
                sub(/[[:space:]]+#.*$/, "", val)
                gsub(/^[[:space:]]+|[[:space:]]+$/, "", val)
            }
            print val
            exit
        }
    ')
    if [ -n "$declared_name" ] && [ "$declared_name" != "$agent_name" ]; then
        echo "❌ $agent_name: name '$declared_name' does not match filename"
        ((error_count++))
        has_errors=true
    fi

    # subagent must be true
    if ! printf '%s\n' "$frontmatter" | grep -Eq "^subagent:[[:space:]]*true[[:space:]]*(#.*)?$"; then
        echo "❌ $agent_name: subagent must be true"
        ((error_count++))
        has_errors=true
    fi

    # Known Antigravity tool registry (antigravity.google/docs/hooks)
    # An unmapped or misspelled tool name makes the subagent hang, so this is an error.
    known_tools="view_file write_to_file replace_file_content multi_replace_file_content list_dir find_by_name grep_search search_web read_url_content run_command manage_task schedule list_permissions ask_permission invoke_subagent define_subagent send_message manage_subagents ask_question generate_image"

    # tools: must be declared — the field defaults to an empty list, it does NOT inherit
    tool_list=$(printf '%s\n' "$frontmatter" | awk '
        /^tools:[[:space:]]*\[.*\][[:space:]]*(#.*)?$/ {
            line=$0
            sub(/^tools:[[:space:]]*\[/, "", line)
            sub(/\][[:space:]]*(#.*)?$/, "", line)
            n=split(line, arr, ",")
            for (i=1; i<=n; i++) {
                gsub(/^[[:space:]"'\'']+|[[:space:]"'\'']+$/, "", arr[i])
                if (arr[i] != "") print arr[i]
            }
            next
        }
        /^tools:/{flag=1;next}
        /^---[[:space:]]*$/{flag=0;next}
        /^[a-zA-Z]/{flag=0}
        flag && /^[[:space:]]+-[[:space:]]*[^[:space:]#]+/ {
            sub(/^[[:space:]]+-[[:space:]]*/, "")
            sub(/[[:space:]]*#.*$/, "")
            gsub(/^[[:space:]"'\'']+|[[:space:]"'\'']+$/, "")
            if ($0 != "") print
        }
    ')

    if [ -z "$tool_list" ]; then
        echo "❌ $agent_name: No tools declared (tools: defaults to empty, it does not inherit)"
        ((error_count++))
        has_errors=true
    else
        for tool in $tool_list; do
            case " $known_tools " in
                *" $tool "*) ;;
                browser_*|*" browser_"*) ;;
                *)
                    if [ "${tool#browser_}" = "$tool" ]; then
                        echo "❌ $agent_name: Unknown tool '$tool' (typos make subagents hang)"
                        ((error_count++))
                        has_errors=true
                    fi
                    ;;
            esac
        done
    fi

    # Referenced skills must exist
    while read -r skill_ref; do
        [ -n "$skill_ref" ] || continue
        if [ ! -f ".agents/$skill_ref/SKILL.md" ]; then
            echo "❌ $agent_name: References missing skill '$skill_ref'"
            ((error_count++))
            has_errors=true
        fi
    done < <(printf '%s\n' "$frontmatter" | grep -oE "^[[:space:]]+- skills/[a-z0-9-]+" | sed 's/^[[:space:]]*-[[:space:]]*//')

    # Return Contract keeps orchestrator context lean
    if ! grep -q "Return Contract" "$agent_file"; then
        echo "⚠️  $agent_name: Missing Return Contract section"
    fi

    if [ "$has_errors" = false ]; then
        echo "✅ $agent_name"
    fi
done

echo ""
echo "───────────────────────────────────────────────────────"
echo ""
echo "Subagents checked: $agents_checked"
echo "Errors: $error_count"
echo ""

if [ $error_count -eq 0 ]; then
    echo "✅ All subagents valid!"
    exit 0
else
    echo "❌ Validation failed"
    exit 1
fi
