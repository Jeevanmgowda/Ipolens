---
description: Update GSD to the latest version from GitHub
---

# /update Workflow

<objective>
Update GSD for Antigravity to the latest version from GitHub.
</objective>

<process>

## 1. Check Current Version

**PowerShell:**
```powershell
$currentVersion = $null
$versionFile = if (Test-Path "VERSION") { (Get-Content "VERSION" -Raw).Trim() } else { $null }
if (Test-Path "CHANGELOG.md") {
    $match = Select-String -Path "CHANGELOG.md" -Pattern "## \[(\d+\.\d+\.\d+)\]" |
        Select-Object -First 1
    if ($match) { $currentVersion = $match.Matches.Groups[1].Value }
}
if ($currentVersion -and $versionFile -and ($currentVersion -eq $versionFile)) {
    Write-Output "Current version: $currentVersion"
} elseif ($currentVersion -or $versionFile) {
    Write-Output "Current version: mismatched or incomplete (CHANGELOG.md=$currentVersion, VERSION=$versionFile)"
    $currentVersion = $null
} else {
    Write-Output "Current version: unknown (CHANGELOG.md/VERSION missing or unreadable)"
}
```

**Bash:**
```bash
version=""
version_file=""
[ -f "VERSION" ] && version_file=$(tr -d '[:space:]' < VERSION)
if [ -f "CHANGELOG.md" ]; then
    version=$(sed -nE 's/.*## \[([0-9]+\.[0-9]+\.[0-9]+)\].*/\1/p' CHANGELOG.md | head -1)
fi
if [ -n "$version" ] && [ -n "$version_file" ] && [ "$version" = "$version_file" ]; then
    echo "Current version: $version"
elif [ -n "$version" ] || [ -n "$version_file" ]; then
    echo "Current version: mismatched or incomplete (CHANGELOG.md=$version, VERSION=$version_file)"
    version=""
else
    echo "Current version: unknown (CHANGELOG.md/VERSION missing or unreadable)"
fi
```

---

## 2. Fetch Latest from GitHub

```bash
# Clone latest to temp directory
git clone --depth 1 https://github.com/toonight/get-shit-done-for-antigravity.git .gsd-update-temp
```

---

## 3. Compare Versions

**PowerShell:**
```powershell
$remoteMatch = Select-String -Path ".gsd-update-temp/CHANGELOG.md" -Pattern "## \[(\d+\.\d+\.\d+)\]" |
    Select-Object -First 1
$remoteVersion = if ($remoteMatch) { $remoteMatch.Matches.Groups[1].Value } else { $null }
if (-not $remoteVersion) {
    Write-Error "Failed to read remote version from .gsd-update-temp/CHANGELOG.md"
    exit 1
}

Write-Output "Remote version: $remoteVersion"
```

**Bash:**
```bash
remote_version=$(sed -nE 's/.*## \[([0-9]+\.[0-9]+\.[0-9]+)\].*/\1/p' .gsd-update-temp/CHANGELOG.md | head -1)
if [ -z "$remote_version" ]; then
    echo "Error: Failed to read remote version from .gsd-update-temp/CHANGELOG.md" >&2
    exit 1
fi
echo "Remote version: $remote_version"
```

**If both versions are non-empty and match (`$currentVersion -eq $remoteVersion` / `[ -n "$version" ] && [ "$version" = "$remote_version" ]`):**
```
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
 GSD ► ALREADY UP TO DATE ✓
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

Version: {version}

No updates available.

───────────────────────────────────────────────────────
```
Exit after cleanup.

---

## 4. Show Changes

```
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
 GSD ► UPDATE AVAILABLE
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

Current: {current-version}
Latest:  {remote-version}

Changes:
{Extract from CHANGELOG.md}

───────────────────────────────────────────────────────

Update now?
A) Yes — Apply updates
B) No — Cancel

───────────────────────────────────────────────────────
```

---

## 5. Apply Updates

**Before copying, check for collisions in shared directories (`docs/`, `scripts/`):**

**PowerShell:**
```powershell
foreach ($dir in @("docs", "scripts")) {
    if ((Test-Path ".gsd-update-temp/$dir") -and (Test-Path $dir)) {
        $srcRoot = (Resolve-Path ".gsd-update-temp/$dir").Path
        Get-ChildItem $srcRoot -Recurse -File | ForEach-Object {
            $rel = $_.FullName.Substring($srcRoot.Length + 1)
            $dest = Join-Path $dir $rel
            if (Test-Path $dest) { $dest }
        }
    }
}
```

**Bash:**
```bash
for dir in docs scripts; do
    if [ -d ".gsd-update-temp/$dir" ] && [ -d "$dir" ]; then
        (cd ".gsd-update-temp/$dir" && find . -type f) | while IFS= read -r f; do
            [ -e "$dir/${f#./}" ] && echo "$dir/${f#./}"
        done
    fi
done
```

**If any collisions are found:** Ask the user to confirm replacing those project-owned files before proceeding (omit any declined paths from the copy steps below).

**If user confirms:**

**PowerShell:**
```powershell
$ErrorActionPreference = 'Stop'

# Abort if previous backups exist so retries never overwrite or delete them
$existingBackups = @(".agent.backup", ".agents.backup", ".gsd/templates.backup", "docs.backup", "scripts.backup") | Where-Object { Test-Path $_ }
if ($existingBackups) {
    Write-Error "Existing backup(s) found: $($existingBackups -join ', '). Restore or remove them before retrying."
    exit 1
}

# Backup current
Copy-Item -Recurse ".agent" ".agent.backup"
Copy-Item -Recurse ".agents" ".agents.backup"
Copy-Item -Recurse ".gsd/templates" ".gsd/templates.backup"
if (Test-Path "docs") { Copy-Item -Recurse "docs" "docs.backup" }
if (Test-Path "scripts") { Copy-Item -Recurse "scripts" "scripts.backup" }

# Update workflows, skills, adapters, docs, and scripts (preserve user's .gsd state)
Copy-Item -Recurse -Force ".gsd-update-temp/.agent/*" ".agent/"
Copy-Item -Recurse -Force ".gsd-update-temp/.agents/*" ".agents/"
if (Test-Path ".gsd-update-temp/adapters") { New-Item -ItemType Directory -Force "adapters" | Out-Null; Copy-Item -Recurse -Force ".gsd-update-temp/adapters/*" "adapters/" }
if (Test-Path ".gsd-update-temp/docs") { New-Item -ItemType Directory -Force "docs" | Out-Null; Copy-Item -Recurse -Force ".gsd-update-temp/docs/*" "docs/" }
if (Test-Path ".gsd-update-temp/scripts") { New-Item -ItemType Directory -Force "scripts" | Out-Null; Copy-Item -Recurse -Force ".gsd-update-temp/scripts/*" "scripts/" }

# Update .gsd templates, references, and examples only (preserve user-owned .gsd/ state)
Copy-Item -Recurse -Force ".gsd-update-temp/.gsd/templates/*" ".gsd/templates/"
if (Test-Path ".gsd-update-temp/.gsd/references") { New-Item -ItemType Directory -Force ".gsd/references" | Out-Null; Copy-Item -Recurse -Force ".gsd-update-temp/.gsd/references/*" ".gsd/references/" }
if (Test-Path ".gsd-update-temp/.gsd/examples") { New-Item -ItemType Directory -Force ".gsd/examples" | Out-Null; Copy-Item -Recurse -Force ".gsd-update-temp/.gsd/examples/*" ".gsd/examples/" }

# Update root config files
Copy-Item -Force ".gsd-update-temp/GSD-STYLE.md" "./"
Copy-Item -Force ".gsd-update-temp/PROJECT_RULES.md" "./"
if (Test-Path ".gsd-update-temp/model_capabilities.yaml") { Copy-Item -Force ".gsd-update-temp/model_capabilities.yaml" "./" }

# Record new version and changelog only after all component updates succeed
Copy-Item -Force ".gsd-update-temp/CHANGELOG.md" "./"
Copy-Item -Force ".gsd-update-temp/VERSION" "./"
```

**Bash:**
```bash
set -e

# Abort if previous backups exist so retries never overwrite or delete them
for b in .agent.backup .agents.backup .gsd/templates.backup docs.backup scripts.backup; do
    if [ -e "$b" ]; then
        echo "Error: Existing backup found ($b). Restore or remove it before retrying." >&2
        exit 1
    fi
done

# Backup current
cp -r .agent .agent.backup
cp -r .agents .agents.backup
cp -r .gsd/templates .gsd/templates.backup
[ -d "docs" ] && cp -r docs docs.backup
[ -d "scripts" ] && cp -r scripts scripts.backup

# Update workflows, skills, adapters, docs, and scripts (preserve user's .gsd state)
cp -r .gsd-update-temp/.agent/* .agent/
cp -r .gsd-update-temp/.agents/* .agents/
[ -d ".gsd-update-temp/adapters" ] && mkdir -p adapters && cp -r .gsd-update-temp/adapters/* adapters/
[ -d ".gsd-update-temp/docs" ] && mkdir -p docs && cp -r .gsd-update-temp/docs/* docs/
[ -d ".gsd-update-temp/scripts" ] && mkdir -p scripts && cp -r .gsd-update-temp/scripts/* scripts/

# Update .gsd templates, references, and examples only (preserve user-owned .gsd/ state)
cp -r .gsd-update-temp/.gsd/templates/* .gsd/templates/
[ -d ".gsd-update-temp/.gsd/references" ] && mkdir -p .gsd/references && cp -r .gsd-update-temp/.gsd/references/* .gsd/references/
[ -d ".gsd-update-temp/.gsd/examples" ] && mkdir -p .gsd/examples && cp -r .gsd-update-temp/.gsd/examples/* .gsd/examples/

# Update root config files
cp .gsd-update-temp/GSD-STYLE.md ./
cp .gsd-update-temp/PROJECT_RULES.md ./
[ -f ".gsd-update-temp/model_capabilities.yaml" ] && cp .gsd-update-temp/model_capabilities.yaml ./

# Record new version and changelog only after all component updates succeed
cp .gsd-update-temp/CHANGELOG.md ./
cp .gsd-update-temp/VERSION ./
```

---

## 6. Cleanup

**If Step 5 failed:** Report the copy failure, remove `.gsd-update-temp` (`Remove-Item -Recurse -Force ".gsd-update-temp" -ErrorAction SilentlyContinue` in PowerShell / `rm -rf .gsd-update-temp` in Bash) so `/update` can retry, and **stop here** without deleting `.agent.backup`, `.agents.backup`, `.gsd/templates.backup`, `docs.backup`, or `scripts.backup` (so the user can restore from backups), and skip Step 7.

**Only after Step 5 succeeds completely:**

**PowerShell:**
```powershell
Remove-Item -Recurse -Force ".gsd-update-temp"
Remove-Item -Recurse -Force ".agent.backup"
Remove-Item -Recurse -Force ".agents.backup"
Remove-Item -Recurse -Force ".gsd/templates.backup"
if (Test-Path "docs.backup") { Remove-Item -Recurse -Force "docs.backup" }
if (Test-Path "scripts.backup") { Remove-Item -Recurse -Force "scripts.backup" }
```

**Bash:**
```bash
rm -rf .gsd-update-temp
rm -rf .agent.backup
rm -rf .agents.backup
rm -rf .gsd/templates.backup
rm -rf docs.backup scripts.backup
```

---

## 7. Confirm

Only display this confirmation when Steps 5–6 succeeded without errors:

```
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
 GSD ► UPDATED ✓
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

Updated to version {remote-version}

───────────────────────────────────────────────────────

/whats-new — See what changed

───────────────────────────────────────────────────────
```

</process>

<preserved_files>
These user files are NEVER overwritten:
- .gsd/SPEC.md
- .gsd/ROADMAP.md
- .gsd/STATE.md
- .gsd/ARCHITECTURE.md
- .gsd/STACK.md
- .gsd/DECISIONS.md
- .gsd/JOURNAL.md
- .gsd/TODO.md
- .gsd/phases/*
- .gemini/GEMINI.md
</preserved_files>
