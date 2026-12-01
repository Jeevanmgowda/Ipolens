---
description: Insert a phase between existing phases (renumbers subsequent)
argument-hint: "<position> <phase-name>"
---

# /insert-phase Workflow

<objective>
Insert a new phase at a specific position, renumbering all subsequent phases.
</objective>

<process>

## 1. Parse Arguments

Extract:
- **Position** — Where to insert (e.g., 2 inserts before current Phase 2)
- **Name** — Phase title

---

## 2. Validate Position

**PowerShell:**
```powershell
$totalPhases = (Select-String -Path ".gsd/ROADMAP.md" -Pattern "### Phase \d+").Count
if ($position -lt 1 -or $position -gt $totalPhases + 1) {
    Write-Error "Invalid position. Valid: 1-$($totalPhases + 1)"
    exit 1
}
```

**Bash:**
```bash
total_phases=$(grep -c "### Phase [0-9]" ".gsd/ROADMAP.md")
if [ "$position" -lt 1 ] || [ "$position" -gt $((total_phases + 1)) ]; then
    echo "Error: Invalid position. Valid: 1-$((total_phases + 1))" >&2
    exit 1
fi
```

---

## 3. Gather Phase Information

Ask for:
- **Objective** — What this phase achieves
- **Dependencies** — What it needs from earlier phases

---

## 4. Renumber Existing Phases

For phases >= position, increment phase number by 1.

**Also update** (ensuring every reference continues to identify the same original phase):
- Phase directory names (`.gsd/phases/{N}/`) and phase-numbered filenames
- Cross-references and links in `PLAN.md` and other phase files
- Dependencies and links in `ROADMAP.md`
- Phase references and traceability links in `REQUIREMENTS.md` (if present)

---

## 5. Insert New Phase

Add at position with correct numbering.

---

## 6. Update STATE.md

If currently in a phase >= position, update position reference.

---

## 7. Commit

Stage only the planning files and phase directories updated by this workflow (preserving unrelated changes as unstaged):

```bash
git add .gsd/ROADMAP.md .gsd/STATE.md
[ -f ".gsd/REQUIREMENTS.md" ] && git add .gsd/REQUIREMENTS.md
[ -n "$(git status --porcelain -- .gsd/phases/)" ] && git add .gsd/phases/
git commit -m "docs: insert phase {N} - {name} (renumbered {M} phases)"
```

---

## 8. Display Result

```
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
 GSD ► PHASE INSERTED ✓
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

Inserted: Phase {N}: {name}
Renumbered: Phases {N+1} through {M}

───────────────────────────────────────────────────────

▶ NEXT

/plan {N} — Create plans for new phase
/progress — See updated roadmap

───────────────────────────────────────────────────────
```

</process>

<warning>
Phase insertion can be disruptive. Consider:
- In-progress phases may have commits referencing old numbers
- Existing plans reference phase numbers
- Use sparingly and early in milestone lifecycle
</warning>
