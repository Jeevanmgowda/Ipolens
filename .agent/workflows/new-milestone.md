---
description: Create a new milestone with phases
argument-hint: "<milestone-name>"
---

# /new-milestone Workflow

<objective>
Define a new milestone with goal, phases, and success criteria.
</objective>

<process>

## 1. Validate SPEC Exists

**PowerShell:**
```powershell
if (-not (Test-Path ".gsd/SPEC.md")) {
    Write-Error "SPEC.md required. Run /new-project first."
    exit 1
}
```

**Bash:**
```bash
if [ ! -f ".gsd/SPEC.md" ]; then
    echo "Error: SPEC.md required. Run /new-project first." >&2
    exit 1
fi
```

---

## 2. Gather Milestone Information

Ask for:
- **Name** — Milestone identifier (e.g., "v1.0", "MVP", "Beta")
- **Goal** — What does this milestone achieve?
- **Must-haves** — Non-negotiable deliverables
- **Nice-to-haves** — Optional if time permits

---

## 3. Generate Phase Breakdown

Based on goal and must-haves, suggest phases:

```markdown
## Suggested Phases

Phase 1: {Foundation/Setup}
Phase 2: {Core Feature A}
Phase 3: {Core Feature B}
Phase 4: {Integration/Polish}
Phase 5: {Verification/Launch}
```

Ask user to confirm or modify.

---

## 4. Update ROADMAP.md

Before resetting phase numbering at Phase 1, archive any existing `.gsd/phases/*` artifacts so the new milestone cannot reuse prior research, plans, or summaries:

**PowerShell:**
```powershell
if (Test-Path ".gsd/phases/*") {
    $archiveDir = ".gsd/milestones/previous-$(Get-Date -Format 'yyyyMMdd-HHmmss')"
    New-Item -ItemType Directory -Force $archiveDir | Out-Null
    Move-Item ".gsd/phases/*" "$archiveDir/" -ErrorAction Stop
}
```

**Bash:**
```bash
if compgen -G ".gsd/phases/*" > /dev/null; then
    archive_dir=".gsd/milestones/previous-$(date +%Y%m%d-%H%M%S)"
    mkdir -p "$archive_dir"
    mv .gsd/phases/* "$archive_dir/"
fi
```

```markdown
# ROADMAP.md

> **Current Milestone**: {name}
> **Goal**: {goal}

## Must-Haves
- [ ] {must-have 1}
- [ ] {must-have 2}

## Phases

### Phase 1: {name}
**Status**: ⬜ Not Started
**Objective**: {description}

### Phase 2: {name}
**Status**: ⬜ Not Started
**Objective**: {description}

...
```

---

## 5. Update STATE.md

```markdown
## Current Position
- **Milestone**: {name}
- **Phase**: Not started
- **Status**: Milestone planned
```

---

## 5b. Reset Session Files (if starting fresh)

If DECISIONS.md or JOURNAL.md contain entries from a previous milestone, reset them to prevent monolithic growth:

**PowerShell:**
```powershell
$archiveDir = ".gsd/milestones/previous-$(Get-Date -Format 'yyyyMMdd-HHmmss')"
if ((Test-Path ".gsd/DECISIONS.md") -and (Get-Content ".gsd/DECISIONS.md" | Measure-Object -Line).Lines -gt 5) {
    New-Item -ItemType Directory -Force $archiveDir | Out-Null
    Copy-Item ".gsd/DECISIONS.md" "$archiveDir/DECISIONS.md" -ErrorAction Stop
    if (-not (Test-Path "$archiveDir/DECISIONS.md")) { throw "Failed to archive DECISIONS.md" }
    Set-Content ".gsd/DECISIONS.md" "# Decisions`n`n> Previous milestone decisions archived in ``$archiveDir/DECISIONS.md```n`n---`n"
}
if ((Test-Path ".gsd/JOURNAL.md") -and (Get-Content ".gsd/JOURNAL.md" | Measure-Object -Line).Lines -gt 5) {
    New-Item -ItemType Directory -Force $archiveDir | Out-Null
    Copy-Item ".gsd/JOURNAL.md" "$archiveDir/JOURNAL.md" -ErrorAction Stop
    if (-not (Test-Path "$archiveDir/JOURNAL.md")) { throw "Failed to archive JOURNAL.md" }
    Set-Content ".gsd/JOURNAL.md" "# Journal`n`n> Previous milestone journal archived in ``$archiveDir/JOURNAL.md```n`n---`n"
}
```

**Bash:**
```bash
archive_dir=".gsd/milestones/previous-$(date +%Y%m%d-%H%M%S)"
if [ -f ".gsd/DECISIONS.md" ] && [ "$(wc -l < .gsd/DECISIONS.md)" -gt 5 ]; then
    mkdir -p "$archive_dir"
    cp ".gsd/DECISIONS.md" "$archive_dir/DECISIONS.md" && [ -f "$archive_dir/DECISIONS.md" ] || exit 1
    printf '# Decisions\n\n> Previous milestone decisions archived in `%s/DECISIONS.md`\n\n---\n' "$archive_dir" > .gsd/DECISIONS.md
fi
if [ -f ".gsd/JOURNAL.md" ] && [ "$(wc -l < .gsd/JOURNAL.md)" -gt 5 ]; then
    mkdir -p "$archive_dir"
    cp ".gsd/JOURNAL.md" "$archive_dir/JOURNAL.md" && [ -f "$archive_dir/JOURNAL.md" ] || exit 1
    printf '# Journal\n\n> Previous milestone journal archived in `%s/JOURNAL.md`\n\n---\n' "$archive_dir" > .gsd/JOURNAL.md
fi
```

> **Note:** Only resets if files have grown beyond a header. If running `/complete-milestone` first, files are already archived and reset.

---

## 6. Commit

```bash
git add .gsd/ROADMAP.md .gsd/STATE.md
for p in .gsd/phases/ .gsd/milestones/ .gsd/DECISIONS.md .gsd/JOURNAL.md; do
    [ -n "$(git status --porcelain -- "$p")" ] && git add "$p"
done
git commit -m "docs: create milestone {name}"
```

---

## 7. Offer Next Steps

```
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
 GSD ► MILESTONE CREATED ✓
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

Milestone: {name}
Phases: {N}

───────────────────────────────────────────────────────

▶ NEXT

/plan 1 — Create Phase 1 execution plans

───────────────────────────────────────────────────────
```

</process>
