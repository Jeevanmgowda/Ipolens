---
description: Create and manage a time-boxed sprint for quick focused work
argument-hint: "[new|status|close] [sprint-name]"
---

# /sprint Workflow

<objective>
Manage time-boxed sprints for quick, focused work outside the full milestone/phase cycle.
Sprints are ideal for bug fixes, small features, or exploratory work that doesn't warrant a full planning cycle.
</objective>

<process>

## 1. Parse Arguments

Extract from $ARGUMENTS:
- **Action**: `new` (default), `status`, or `close`
- **Sprint name**: identifier for the sprint

**If no arguments:** Default to `new` and ask for sprint details.

---

## 2a. Action: New Sprint

### Check for Active Sprint

Before creating `.gsd/SPRINT.md` or updating `.gsd/STATE.md`, check whether an active sprint already exists:
- **PowerShell:** `Test-Path ".gsd/SPRINT.md"`
- **Bash:** `[ -f ".gsd/SPRINT.md" ]`

If `.gsd/SPRINT.md` exists, stop and require the user to close or archive the active sprint first (`/sprint close`), preserving `.gsd/SPRINT.md` and the saved `### Prior Position` in `.gsd/STATE.md`.

### Gather Sprint Information

Ask for:
- **Name** — Sprint identifier (e.g., "bugfix-auth", "spike-caching")
- **Goal** — One sentence describing the sprint goal
- **Duration** — Timeframe (e.g., "2 days", "1 week")
- **Scope** — Tasks included and explicitly excluded

### Create Sprint File

Create `.gsd/SPRINT.md` using the template from `.gsd/templates/sprint.md`:

```markdown
# Sprint {N} — {Sprint Name}

> **Duration**: {start-date} to {end-date}
> **Status**: In Progress

## Goal
{One sentence goal}

## Scope

### Included
- {Task 1}
- {Task 2}

### Explicitly Excluded
- {Out of scope item}

## Tasks

| Task | Assignee | Status | Est. Hours |
|------|----------|--------|------------|
| {Task 1} | Claude | ⬜ Todo | — |
| {Task 2} | Claude | ⬜ Todo | — |

## Daily Log

### {today's date}
- Sprint created
```

### Update STATE.md

Before replacing `## Current Position`, read and record the existing `Milestone`, `Phase`, and `Plan` in a `### Prior Position` block in `.gsd/STATE.md` so they can be restored when the sprint closes:

```markdown
## Current Position
- **Sprint**: {name}
- **Status**: Sprint in progress
- **Milestone**: (paused if active)

### Prior Position
- **Milestone**: {previous milestone or none}
- **Phase**: {previous phase or none}
- **Plan**: {previous plan or none}
```

### Commit

```bash
git add .gsd/SPRINT.md .gsd/STATE.md
git commit --only .gsd/SPRINT.md .gsd/STATE.md -m "docs: create sprint {name}"
```

---

## 2b. Action: Status

Read `.gsd/SPRINT.md` and display:

```
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
 GSD ► SPRINT STATUS
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

Sprint: {name}
Duration: {start} to {end}
Tasks: {done}/{total} complete

{task table}

───────────────────────────────────────────────────────
```

---

## 2c. Action: Close

### Verify Sprint Complete

Check all tasks are done or explicitly deferred.

### Generate Retrospective

Append to `.gsd/SPRINT.md`:

```markdown
## Retrospective ({date})

### What Went Well
- {auto-extract from daily log}

### What Could Improve
- {identify blockers or friction}

### Action Items
- [ ] {carry-forward items}
```

### Archive Sprint

**PowerShell:**
```powershell
New-Item -ItemType Directory -Force ".gsd/sprints"
$archivePath = ".gsd/sprints/{name}-SPRINT.md"
if (Test-Path $archivePath) { $archivePath = ".gsd/sprints/{name}-$(Get-Date -Format 'yyyyMMdd-HHmmss')-SPRINT.md" }
Move-Item ".gsd/SPRINT.md" $archivePath
```

**Bash:**
```bash
mkdir -p .gsd/sprints
archive_path=".gsd/sprints/{name}-SPRINT.md"
[ -e "$archive_path" ] && archive_path=".gsd/sprints/{name}-$(date +%Y%m%d-%H%M%S)-SPRINT.md"
mv -n .gsd/SPRINT.md "$archive_path"
```

### Update STATE.md

Restore the saved `Milestone`, `Phase`, and `Plan` from `### Prior Position` back into `## Current Position` (and remove `### Prior Position`), or mark as idle if none was active.

### Commit

```bash
git add .gsd/SPRINT.md "{archive-path}" .gsd/STATE.md
git commit --only .gsd/SPRINT.md "{archive-path}" .gsd/STATE.md -m "docs: close sprint {name}"
```

### Display Result

```
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
 GSD ► SPRINT CLOSED ✓
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

Sprint: {name}
Tasks completed: {N}/{total}

───────────────────────────────────────────────────────

▶ NEXT

/resume — Return to milestone work
/sprint new — Start another sprint

───────────────────────────────────────────────────────
```

</process>

<related>
## Related

### Workflows
| Command | Relationship |
|---------|--------------|
| `/plan` | Full planning cycle (use for milestone work) |
| `/execute` | Full execution cycle (use for milestone work) |
| `/pause` | Pause current work for handoff |

### Templates
| Template | Purpose |
|----------|---------|
| `sprint.md` | Sprint document structure |
</related>
