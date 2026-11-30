#!/bin/bash
# GSD Skill Validation Script
# Validates all skill directories for required structure

error_count=0
skills_checked=0

echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
echo " GSD ► VALIDATING SKILLS"
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
echo ""

for skill_dir in .agents/skills/*/; do
    ((skills_checked++))
    skill_name=$(basename "$skill_dir")
    skill_file="$skill_dir/SKILL.md"
    has_errors=false
    
    # Check SKILL.md exists
    if [ ! -f "$skill_file" ]; then
        echo "❌ $skill_name: Missing SKILL.md"
        ((error_count++))
        continue
    fi
    
    # Extract opening frontmatter block (normalizing CRLF to LF)
    frontmatter=$(awk '{sub(/\r$/, "")} NR==1 && /^---[[:space:]]*$/ {in_fm=1; next} in_fm && /^---[[:space:]]*$/ {closed=1; exit} in_fm {print} END {if (!closed) exit 1}' "$skill_file" 2>/dev/null) || frontmatter=""
    if [ -z "$frontmatter" ]; then
        echo "❌ $skill_name: Missing or unclosed frontmatter"
        ((error_count++))
        has_errors=true
    fi
    
    # Check for name field
    if ! printf '%s\n' "$frontmatter" | grep -q "^name:"; then
        echo "❌ $skill_name: Missing name in frontmatter"
        ((error_count++))
        has_errors=true
    fi
    
    # Check for description field
    if ! printf '%s\n' "$frontmatter" | grep -q "^description:"; then
        echo "❌ $skill_name: Missing description in frontmatter"
        ((error_count++))
        has_errors=true
    fi
    
    if [ "$has_errors" = false ]; then
        echo "✅ $skill_name"
    fi
done

echo ""
echo "───────────────────────────────────────────────────────"
echo ""
echo "Skills checked: $skills_checked"
echo "Errors: $error_count"
echo ""

if [ $error_count -eq 0 ]; then
    echo "✅ All skills valid!"
    exit 0
else
    echo "❌ Validation failed"
    exit 1
fi
