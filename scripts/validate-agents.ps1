# GSD Subagent Validation Script
# Validates all subagent definitions in .agents/agents/

$ErrorCount = 0
$AgentsChecked = 0

Write-Host "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━" -ForegroundColor Cyan
Write-Host " GSD ► VALIDATING SUBAGENTS" -ForegroundColor Cyan
Write-Host "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━" -ForegroundColor Cyan
Write-Host ""

if (-not (Test-Path ".agents/agents" -PathType Container)) {
    Write-Host "❌ Missing .agents/agents/ directory" -ForegroundColor Red
    exit 1
}

try {
    $agents = Get-ChildItem ".agents/agents" -Filter "*.md" -File -ErrorAction Stop
} catch {
    Write-Host "❌ Failed to enumerate .agents/agents/: $($_.Exception.Message)" -ForegroundColor Red
    exit 1
}

foreach ($agent in $agents) {
    $AgentsChecked++
    $agentName = [System.IO.Path]::GetFileNameWithoutExtension($agent.Name)
    $hasErrors = $false

    $content = Get-Content $agent.FullName -Raw

    # Extract opening frontmatter block
    $frontmatter = ""
    if ($content -match "(?s)\A---[ \t]*\r?\n(.*?)\r?\n---[ \t]*(?:\r?\n|\z)") {
        $frontmatter = $Matches[1]
    } else {
        Write-Host "❌ ${agentName}: Missing or unclosed frontmatter" -ForegroundColor Red
        $ErrorCount++
        $hasErrors = $true
    }

    # Check required fields
    foreach ($field in @("name", "description", "subagent")) {
        if ($frontmatter -notmatch "(?m)^${field}:") {
            Write-Host "❌ ${agentName}: Missing $field in frontmatter" -ForegroundColor Red
            $ErrorCount++
            $hasErrors = $true
        }
    }

    # name must match filename (invoke_subagent targets the name field)
    if ($frontmatter -match "(?m)^name:[ \t]*(.+?)[ \t]*\r?$") {
        $rawName = $Matches[1].Trim()
        if ($rawName -match '^"([^"]*)"(?:\s*#.*)?$') {
            $declaredName = $Matches[1]
        } elseif ($rawName -match "^'([^']*)'(?:\s*#.*)?$") {
            $declaredName = $Matches[1]
        } else {
            $declaredName = ($rawName -replace '\s+#.*$', '').Trim()
        }
        if ($declaredName -ne $agentName) {
            Write-Host "❌ ${agentName}: name '$declaredName' does not match filename" -ForegroundColor Red
            $ErrorCount++
            $hasErrors = $true
        }
    }

    # subagent must be true
    if ($frontmatter -notmatch "(?m)^subagent:[ \t]*true[ \t]*(?:#.*)?\r?$") {
        Write-Host "❌ ${agentName}: subagent must be true" -ForegroundColor Red
        $ErrorCount++
        $hasErrors = $true
    }

    # Known Antigravity tool registry (antigravity.google/docs/hooks)
    # An unmapped or misspelled tool name makes the subagent hang, so this is an error.
    $knownTools = @(
        "view_file", "write_to_file", "replace_file_content", "multi_replace_file_content",
        "list_dir", "find_by_name", "grep_search", "search_web", "read_url_content",
        "run_command", "manage_task", "schedule", "list_permissions", "ask_permission",
        "invoke_subagent", "define_subagent", "send_message", "manage_subagents",
        "ask_question", "generate_image"
    )

    # tools: must be declared - the field defaults to an empty list, it does NOT inherit
    $declaredTools = @()
    if ($frontmatter -match "(?ms)^tools:[ \t]*(?:#[^\r\n]*)?\r?\n((?:(?:[ \t]+-[ \t]*\S+[^\r\n]*|[ \t]*(?:#[^\r\n]*)?)(?:\r?\n|\z))+)") {
        $declaredTools = @([regex]::Matches($Matches[1], "(?m)^[ \t]*-[ \t]*([^\s#]+)") |
            ForEach-Object { $_.Groups[1].Value.Trim('"', "'") } |
            Where-Object { $_ -ne '' })
    } elseif ($frontmatter -match "(?m)^tools:[ \t]*\[([^\]]*)\]") {
        $declaredTools = @($Matches[1].Split(',') |
            ForEach-Object { $_.Trim().Trim('"', "'") } |
            Where-Object { $_ -ne '' })
    }

    if ($declaredTools.Count -eq 0) {
        Write-Host "❌ ${agentName}: No tools declared (tools: defaults to empty, it does not inherit)" -ForegroundColor Red
        $ErrorCount++
        $hasErrors = $true
    } else {
        foreach ($tool in $declaredTools) {
            if (($knownTools -notcontains $tool) -and ($tool -notlike "browser_*")) {
                Write-Host "❌ ${agentName}: Unknown tool '$tool' (typos make subagents hang)" -ForegroundColor Red
                $ErrorCount++
                $hasErrors = $true
            }
        }
    }

    # Referenced skills must exist
    $skillRefs = [regex]::Matches($frontmatter, "(?m)^\s+-\s*(skills/[a-z0-9-]+)")
    foreach ($ref in $skillRefs) {
        $skillPath = Join-Path ".agents" (Join-Path $ref.Groups[1].Value "SKILL.md")
        if (-not (Test-Path $skillPath)) {
            Write-Host "❌ ${agentName}: References missing skill '$($ref.Groups[1].Value)'" -ForegroundColor Red
            $ErrorCount++
            $hasErrors = $true
        }
    }

    # Return Contract keeps orchestrator context lean
    if ($content -notmatch "Return Contract") {
        Write-Host "⚠️  ${agentName}: Missing Return Contract section" -ForegroundColor Yellow
    }

    if (-not $hasErrors) {
        Write-Host "✅ $agentName" -ForegroundColor Green
    }
}

Write-Host ""
Write-Host "───────────────────────────────────────────────────────" -ForegroundColor Gray
Write-Host ""
Write-Host "Subagents checked: $AgentsChecked"
Write-Host "Errors: $ErrorCount" -ForegroundColor $(if ($ErrorCount -gt 0) { "Red" } else { "Green" })
Write-Host ""

if ($ErrorCount -eq 0) {
    Write-Host "✅ All subagents valid!" -ForegroundColor Green
    exit 0
} else {
    Write-Host "❌ Validation failed" -ForegroundColor Red
    exit 1
}
