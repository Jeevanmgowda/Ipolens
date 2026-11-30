---
description: Install GSD into the current project from GitHub
---

# /install Workflow

<objective>
Install GSD for Antigravity into the current project from GitHub.
</objective>

<process>

## 1. Check for Existing Installation

Look for GSD marker directories:

**PowerShell:**
```powershell
$alreadyInstalled = (Test-Path ".agents") -or (Test-Path ".agent") -or (Test-Path ".gsd")
if ($alreadyInstalled) {
    Write-Output "GSD files detected in this project."
}
```

**Bash:**
```bash
if [ -d ".agents" ] || [ -d ".agent" ] || [ -d ".gsd" ]; then
    echo "GSD files detected in this project."
fi
```

**If already installed:**
```
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
 GSD ► ALREADY INSTALLED
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

GSD files already exist in this project.

───────────────────────────────────────────────────────

A) Reinstall — Overwrite with latest version
B) Cancel — Keep current installation

If you want to update instead: /update

───────────────────────────────────────────────────────
```

If user chooses Cancel, exit.
If user chooses Reinstall, continue to Step 2.

---

## 2. Clone from GitHub

**PowerShell:**
```powershell
git clone --depth 1 https://github.com/toonight/get-shit-done-for-antigravity.git .gsd-install-temp
if ($LASTEXITCODE -ne 0) { Write-Error "Clone failed"; exit 1 }
```

**Bash:**
```bash
git clone --depth 1 https://github.com/toonight/get-shit-done-for-antigravity.git .gsd-install-temp || exit 1
```

Stop immediately if cloning fails — do not proceed to Step 3 or Step 6.

---

## 3. Copy Files

Before copying, check whether any destination path already exists in the project:

**PowerShell:**
```powershell
@(
  ".agent", ".agents", ".gemini", ".gsd", "adapters", "docs", "scripts",
  ".agents\rules\gsd.md", "PROJECT_RULES.md", "GSD-STYLE.md",
  "model_capabilities.yaml", "VERSION", "CHANGELOG.md"
) | Where-Object { Test-Path $_ }
```

**Bash:**
```bash
for p in .agent .agents .gemini .gsd adapters docs scripts .agents/rules/gsd.md PROJECT_RULES.md GSD-STYLE.md model_capabilities.yaml VERSION CHANGELOG.md; do [ -e "$p" ] && echo "$p"; done
```

**If any collisions are found:** Ask the user whether to overwrite/merge them. Preserve any existing destination files unless the user approves replacing them, and omit any declined paths from the copy commands below.

**PowerShell:**
```powershell
$ErrorActionPreference = 'Stop'

try {
  # Core directories
  Copy-Item -Recurse ".gsd-install-temp\.agent" ".\"
  Copy-Item -Recurse ".gsd-install-temp\.agents" ".\"
  Copy-Item -Recurse ".gsd-install-temp\.gemini" ".\"
  Copy-Item -Recurse ".gsd-install-temp\.gsd" ".\"
  Copy-Item -Recurse ".gsd-install-temp\adapters" ".\"
  Copy-Item -Recurse ".gsd-install-temp\docs" ".\"
  Copy-Item -Recurse ".gsd-install-temp\scripts" ".\"

  # Register rules in Antigravity-discovered location (.agents/rules/)
  New-Item -ItemType Directory -Force ".agents\rules" | Out-Null
  Copy-Item -Force ".gsd-install-temp\.gemini\GEMINI.md" ".agents\rules\gsd.md"

  # Root files
  Copy-Item -Force ".gsd-install-temp\PROJECT_RULES.md" ".\"
  Copy-Item -Force ".gsd-install-temp\GSD-STYLE.md" ".\"
  Copy-Item -Force ".gsd-install-temp\model_capabilities.yaml" ".\"
  Copy-Item -Force ".gsd-install-temp\VERSION" ".\"
  Copy-Item -Force ".gsd-install-temp\CHANGELOG.md" ".\"
} catch {
  Remove-Item -Recurse -Force ".gsd-install-temp" -ErrorAction SilentlyContinue
  throw
}
```

**Bash:**
```bash
set -e
trap 'rm -rf .gsd-install-temp' ERR

# Core directories
cp -r .gsd-install-temp/.agent ./
cp -r .gsd-install-temp/.agents ./
cp -r .gsd-install-temp/.gemini ./
cp -r .gsd-install-temp/.gsd ./
cp -r .gsd-install-temp/adapters ./
cp -r .gsd-install-temp/docs ./
cp -r .gsd-install-temp/scripts ./

# Register rules in Antigravity-discovered location (.agents/rules/)
mkdir -p .agents/rules
cp .gsd-install-temp/.gemini/GEMINI.md .agents/rules/gsd.md

# Root files
cp .gsd-install-temp/PROJECT_RULES.md ./
cp .gsd-install-temp/GSD-STYLE.md ./
cp .gsd-install-temp/model_capabilities.yaml ./
cp .gsd-install-temp/VERSION ./
cp .gsd-install-temp/CHANGELOG.md ./
```

If any copy fails after cloning, remove `.gsd-install-temp` before retrying.

---

## 4. Cleanup

**PowerShell:**
```powershell
Remove-Item -Recurse -Force ".gsd-install-temp"
```

**Bash:**
```bash
rm -rf .gsd-install-temp
```

---

## 5. Add to .gitignore (Optional)

Check if session-local files should be gitignored (do not gitignore `.gsd/STATE.md` or `.gsd/JOURNAL.md`, which `/pause` and other workflows stage and commit):

```
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
 GSD ► ADD TO .gitignore?
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

Recommended .gitignore additions for session-specific files:

.gsd/TODO.md

───────────────────────────────────────────────────────

A) Yes — Add recommended entries
B) No — Skip

───────────────────────────────────────────────────────
```

---

## 6. Confirm Installation

Only display this confirmation after Steps 2–4 have all succeeded without errors:

```
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
 GSD ► INSTALLED ✓
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

GSD for Antigravity has been installed.

Files installed:
• .agent/        (workflows)
• .agents/       (subagents + skills — Agent Skills standard)
• .gemini/       (Gemini integration)
• .gsd/          (project state templates)
• adapters/      (model-specific enhancements)
• docs/          (operational documentation)
• scripts/       (utility scripts)
• PROJECT_RULES.md
• GSD-STYLE.md
• model_capabilities.yaml

───────────────────────────────────────────────────────

Next step:

/new-project — Initialize your project with GSD

───────────────────────────────────────────────────────
```

</process>

<notes>
- This workflow is designed to work from a clean project (no prior GSD installation)
- It copies ALL necessary files, unlike manual installation which may miss some
- For updates to an existing installation, use /update instead
- The /new-project command should be run after installation to set up SPEC.md
</notes>
