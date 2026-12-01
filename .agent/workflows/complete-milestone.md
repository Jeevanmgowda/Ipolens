---
description: Mark current milestone as complete and archive
---

# /complete-milestone Workflow

<objective>
Finalize the current milestone, archive documentation, and prepare for next milestone.
</objective>

<process>

## 1. Verify All Phases Complete

**PowerShell:**
```powershell
# Check ROADMAP.md for incomplete phases
Select-String -Path ".gsd/ROADMAP.md" -Pattern "Not Started|In Progress|Paused|Blocked|⬜|🔄|⏸️|❌"
```

**Bash:**
```bash
# Check ROADMAP.md for incomplete phases
grep -E "Not Started|In Progress|Paused|Blocked|⬜|🔄|⏸️|❌" ".gsd/ROADMAP.md"
```

**If incomplete phases found:**
```
⚠️ Cannot complete milestone — {N} phases incomplete

Run /progress to see status.
```

---

## 2. Run Final Verification

Verify all must-haves from ROADMAP.md:
- Run verification commands
- Capture evidence
- Create VERIFICATION.md if not exists

**Gate — all required checks must pass before continuing:**
- If any must-have or verification check fails, **stop here**. Do not archive, clear `ROADMAP.md`, or announce milestone completion.
- Preserve the current `.gsd/` state and direct the user to run `/plan-milestone-gaps` to resolve the failing checks.
- Proceed to Step 3 only after all verification checks pass.

---

## 3. Generate Milestone Summary

Create `.gsd/milestones/{name}-SUMMARY.md`:

```markdown
# Milestone: {name}

## Completed: {date}

## Deliverables
- ✅ {must-have 1}
- ✅ {must-have 2}

## Phases Completed
1. Phase 1: {name} — {date}
2. Phase 2: {name} — {date}
...

## Metrics
- Total commits: {N}
- Files changed: {M}
- Duration: {days}

## Lessons Learned
{Auto-extract from DECISIONS.md and JOURNAL.md}
```

---

## 4. Archive Current State

**PowerShell:**
```powershell
# Create milestone archive
New-Item -ItemType Directory -Force ".gsd/milestones/{name}"

# Move phase-specific files (skip if already moved on retry)
if (Test-Path ".gsd/phases/*") {
    Move-Item ".gsd/phases/*" ".gsd/milestones/{name}/" -ErrorAction Stop
}

# Archive roadmap, decisions, and journal (prevent monolithic growth across milestones)
if (Test-Path ".gsd/ROADMAP.md") {
    Copy-Item ".gsd/ROADMAP.md" ".gsd/milestones/{name}/ROADMAP.md" -ErrorAction Stop
}
if (Test-Path ".gsd/DECISIONS.md") {
    Copy-Item ".gsd/DECISIONS.md" ".gsd/milestones/{name}/DECISIONS.md" -ErrorAction Stop
    if (-not (Test-Path ".gsd/milestones/{name}/DECISIONS.md")) { throw "Failed to archive DECISIONS.md" }
}
if (Test-Path ".gsd/JOURNAL.md") {
    Copy-Item ".gsd/JOURNAL.md" ".gsd/milestones/{name}/JOURNAL.md" -ErrorAction Stop
    if (-not (Test-Path ".gsd/milestones/{name}/JOURNAL.md")) { throw "Failed to archive JOURNAL.md" }
}
```

**Bash:**
```bash
# Create milestone archive
mkdir -p ".gsd/milestones/{name}"

# Move phase-specific files (skip if already moved on retry)
if compgen -G ".gsd/phases/*" > /dev/null; then
    mv .gsd/phases/* ".gsd/milestones/{name}/" || exit 1
fi

# Archive roadmap, decisions, and journal (prevent monolithic growth across milestones)
[ -f ".gsd/ROADMAP.md" ] && { cp ".gsd/ROADMAP.md" ".gsd/milestones/{name}/ROADMAP.md" || exit 1; }
if [ -f ".gsd/DECISIONS.md" ]; then
    cp ".gsd/DECISIONS.md" ".gsd/milestones/{name}/DECISIONS.md" && [ -f ".gsd/milestones/{name}/DECISIONS.md" ] || exit 1
fi
if [ -f ".gsd/JOURNAL.md" ]; then
    cp ".gsd/JOURNAL.md" ".gsd/milestones/{name}/JOURNAL.md" && [ -f ".gsd/milestones/{name}/JOURNAL.md" ] || exit 1
fi
```

---

## 5. Reset for Next Milestone

Clear ROADMAP.md phases section (keep header).
Update STATE.md to show milestone complete.
If `.gsd/milestones/{name}/MILESTONE.md` exists, set its status to `Complete` (with completion date).

**Gate before resetting:** Verify `.gsd/milestones/{name}/DECISIONS.md` (if `.gsd/DECISIONS.md` existed) and `.gsd/milestones/{name}/JOURNAL.md` (if `.gsd/JOURNAL.md` existed) were archived in Step 4; if either copy failed, **stop** without resetting either original.

**Reset DECISIONS.md** — replace contents with a fresh header referencing the archive:

```markdown
# Decisions

> Previous milestone decisions archived in `.gsd/milestones/{name}/DECISIONS.md`

---
```

**Reset JOURNAL.md** — replace contents with a fresh header:

```markdown
# Journal

> Previous milestone journal archived in `.gsd/milestones/{name}/JOURNAL.md`

---
```

---

## 5c. Refresh Architecture

Update `.gsd/ARCHITECTURE.md` to reflect the current state of the codebase after the milestone:

1. **Scan the project** — identify new components, removed modules, changed dependencies
2. **Update the architecture diagram** — reflect structural changes from this milestone
3. **Update STACK.md** — refresh technology and dependency information
4. **Keep it lean** — remove details about components that no longer exist; summarize, don't accumulate

> This prevents ARCHITECTURE.md from becoming stale or bloated across milestones (addresses the issue where architecture only updates via `/map`).

---

## 5d. Update Requirements

If `.gsd/REQUIREMENTS.md` exists, mark completed requirements:

1. Read each requirement's status
2. Cross-reference with milestone deliverables and verification results
3. Mark satisfied requirements as `Complete`
4. Mark deferred items as `Deferred` with reason
5. Archive the requirements snapshot into `.gsd/milestones/{name}/REQUIREMENTS.md`

---

## 6. Commit and Tag

Stage only the intended milestone files (e.g. `.gsd/`), inspect staged changes for any unrelated work, and remove any unrelated files from staging (`git reset HEAD <file>`) before committing and tagging:

```bash
git add .gsd/
git diff --cached --name-status
# If any unrelated files are staged: git reset HEAD <file>
git commit -m "docs: complete milestone {name}"
git tag -a "{name}" -m "Milestone {name} complete"
```

---

## 7. Celebrate

```
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
 GSD ► MILESTONE COMPLETE 🎉
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

{name}

Phases: {N} completed
Tag: {name}

───────────────────────────────────────────────────────

▶ NEXT

/new-milestone — Start next milestone
/audit-milestone {name} — Review this milestone

───────────────────────────────────────────────────────
```

</process>
