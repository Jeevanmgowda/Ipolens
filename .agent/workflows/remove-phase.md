---
description: Remove a phase from the roadmap (with safety checks)
argument-hint: "<phase-number>"
---

# /remove-phase Workflow

<objective>
Remove a phase from the roadmap, with safety checks for in-progress or completed work.
</objective>

<process>

## 1. Validate Phase Exists

**PowerShell:**
```powershell
$phase = Select-String -Path ".gsd/ROADMAP.md" -Pattern "### Phase ${N}:"
if (-not $phase) {
    Write-Error "Phase $N not found in ROADMAP.md"
    exit 1
}
```

**Bash:**
```bash
if ! grep -q "### Phase $N:" ".gsd/ROADMAP.md"; then
    echo "Error: Phase $N not found in ROADMAP.md" >&2
    exit 1
fi
```

---

## 2. Check Phase Status

**PowerShell:**
```powershell
$match = Select-String -Path ".gsd/ROADMAP.md" -Pattern "### Phase ${N}:" -Context 0,1
$status = ($match.Context.PostContext | Where-Object { $_ -match '\*{0,2}Status\*{0,2}:' }) -replace '.*\*{0,2}Status\*{0,2}:\s*', ''
```

**Bash:**
```bash
status=$(grep -A1 "### Phase ${N}:" ".gsd/ROADMAP.md" | grep -E '\*{0,2}Status\*{0,2}:' | sed -E 's/.*\*{0,2}Status\*{0,2}:[[:space:]]*//')
```

**Safety checks:**

| Status | Action |
|--------|--------|
| ⬜ Not Started | Safe to remove |
| 🔄 In Progress | Warn and confirm |
| ✅ Complete | Error — archive instead |

---

## 3. Check for Dependencies

Are other phases depending on this one?

**PowerShell:**
```powershell
Select-String -Path ".gsd/ROADMAP.md" -Pattern "Depends on.*(?<!\d)(?:Phase\s+)?${N}(?!\d)"
```

**Bash:**
```bash
grep -E "Depends on.*([^0-9]|Phase[[:space:]]+)${N}([^0-9]|$)" ".gsd/ROADMAP.md"
```

**If dependencies exist:**
```
⚠️ Phase {M} depends on Phase {N}

Cannot remove. Consider:
1. Update dependent phases first
2. Use /insert-phase to restructure
```

---

## 4. Confirm Removal

```
⚠️ CONFIRM REMOVAL

Phase {N}: {name}
Status: {status}

This will:
- Remove phase from ROADMAP.md
- Delete .gsd/phases/{N}/ if exists
- Renumber subsequent phases

Type "REMOVE" to confirm:
```

---

## 5. Remove Phase

1. Delete from `.gsd/ROADMAP.md`
2. Remove `.gsd/phases/{N}/` directory
3. Renumber subsequent phases (`N+1` becomes `N`, etc.) in `.gsd/ROADMAP.md`, and rename each corresponding `.gsd/phases/{N+1}/` directory to `.gsd/phases/{N}/` in ascending order
4. Update dependencies and plan references (`phase:` frontmatter, plan filenames/links, and `ROADMAP.md` / `REQUIREMENTS.md` references) to match the renumbered phase numbers

---

## 6. Update STATE.md

- If currently in removed phase (`{N}`), set to previous phase or `"Planning"`.
- If currently in a phase `> {N}`, decrement the current phase number by 1 to match the renumbered roadmap.

---

## 7. Commit

Stage only the planning files and phase directories updated by this workflow (preserving unrelated changes as unstaged):

```bash
git add .gsd/ROADMAP.md .gsd/STATE.md
[ -f ".gsd/REQUIREMENTS.md" ] && git add .gsd/REQUIREMENTS.md
[ -n "$(git status --porcelain -- .gsd/phases/)" ] && git add .gsd/phases/
git commit -m "docs: remove phase {N} - {name}"
```

---

## 8. Display Result

```
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
 GSD ► PHASE REMOVED ✓
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

Removed: Phase {N}: {name}
Renumbered: {M} phases

───────────────────────────────────────────────────────

/progress — See updated roadmap

───────────────────────────────────────────────────────
```

</process>
