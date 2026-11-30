# GSD Skill Validation Script
# Validates all skill directories for required structure

$ErrorCount = 0
$WarningCount = 0
$SkillsChecked = 0

Write-Host "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━" -ForegroundColor Cyan
Write-Host " GSD ► VALIDATING SKILLS" -ForegroundColor Cyan
Write-Host "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━" -ForegroundColor Cyan
Write-Host ""

if (-not (Test-Path ".agents/skills" -PathType Container)) {
    Write-Host "❌ Missing .agents/skills/ directory" -ForegroundColor Red
    exit 1
}

try {
    $skills = Get-ChildItem ".agents/skills" -Directory -ErrorAction Stop
} catch {
    Write-Host "❌ Failed to enumerate .agents/skills/: $($_.Exception.Message)" -ForegroundColor Red
    exit 1
}

foreach ($skill in $skills) {
    $SkillsChecked++
    $skillFile = Join-Path $skill.FullName "SKILL.md"
    $hasErrors = $false
    
    # Check SKILL.md exists
    if (-not (Test-Path $skillFile)) {
        Write-Host "❌ $($skill.Name): Missing SKILL.md" -ForegroundColor Red
        $ErrorCount++
        continue
    }
    
    $content = Get-Content $skillFile -Raw
    
    # Extract opening frontmatter block
    $frontmatter = ""
    if ($content -match "(?s)\A---[ \t]*\r?\n(.*?)\r?\n---[ \t]*(?:\r?\n|\z)") {
        $frontmatter = $Matches[1]
    } else {
        Write-Host "❌ $($skill.Name): Missing or unclosed frontmatter" -ForegroundColor Red
        $ErrorCount++
        $hasErrors = $true
    }
    
    # Check for name field
    if ($frontmatter -notmatch "(?m)^name:") {
        Write-Host "❌ $($skill.Name): Missing name in frontmatter" -ForegroundColor Red
        $ErrorCount++
        $hasErrors = $true
    }
    
    # Check for description field
    if ($frontmatter -notmatch "(?m)^description:") {
        Write-Host "❌ $($skill.Name): Missing description in frontmatter" -ForegroundColor Red
        $ErrorCount++
        $hasErrors = $true
    }
    
    if (-not $hasErrors) {
        Write-Host "✅ $($skill.Name)" -ForegroundColor Green
    }
}

Write-Host ""
Write-Host "───────────────────────────────────────────────────────" -ForegroundColor Gray
Write-Host ""
Write-Host "Skills checked: $SkillsChecked"
Write-Host "Errors: $ErrorCount" -ForegroundColor $(if ($ErrorCount -gt 0) { "Red" } else { "Green" })
Write-Host ""

if ($ErrorCount -eq 0) {
    Write-Host "✅ All skills valid!" -ForegroundColor Green
    exit 0
} else {
    Write-Host "❌ Validation failed" -ForegroundColor Red
    exit 1
}
