# search_repo.ps1 - Search codebase with best available tool
#
# Usage: .\scripts\search_repo.ps1 <pattern> [path] [options]
#
# Examples:
#   .\scripts\search_repo.ps1 "TODO"
#   .\scripts\search_repo.ps1 "function.*login" -Path "src/"
#   .\scripts\search_repo.ps1 "error" -FileType "ts"

param(
    [Parameter(Mandatory = $true, Position = 0)]
    [string]$Pattern,
    
    [Parameter(Position = 1)]
    [string]$Path = ".",
    
    [Parameter()]
    [string]$FileType,
    
    [Parameter()]
    [switch]$CaseSensitive
)

# Try ripgrep first (fastest)
$rgAvailable = Get-Command rg -ErrorAction SilentlyContinue

if ($rgAvailable) {
    Write-Host "# Using ripgrep" -ForegroundColor Gray
    
    $rgArgs = @("-e", $Pattern, $Path, "--color=always")
    
    if ($FileType) {
        $rgArgs += "--type"
        $rgArgs += $FileType
    }
    
    if ($CaseSensitive) {
        $rgArgs += "--case-sensitive"
    } else {
        $rgArgs += "--ignore-case"
    }
    
    & rg @rgArgs
    exit $LASTEXITCODE
}

# Fall back to Select-String
Write-Host "# Using Select-String (install ripgrep for better performance)" -ForegroundColor Gray

$searchParams = @{
    Pattern = $Pattern
    Path    = $Path
}

# Build file filter
if ($FileType) {
    $searchParams.Include = "*.$FileType"
}

if (-not $CaseSensitive) {
    $searchParams.CaseSensitive = $false
}

# Handle directory vs file
if (Test-Path $Path -PathType Container) {
    $searchParams.Path = Join-Path $Path "*"
    $searchParams.Recurse = $true
}

$typeExtensions = @{
    ts   = @(".ts", ".tsx", ".cts", ".mts")
    js   = @(".js", ".jsx", ".cjs", ".mjs")
    py   = @(".py", ".pyi")
    md   = @(".md", ".markdown", ".mdx")
    yaml = @(".yaml", ".yml")
}
$allowedExtensions = if ($FileType) {
    $key = $FileType.TrimStart('.').ToLowerInvariant()
    if ($typeExtensions.ContainsKey($key)) { $typeExtensions[$key] } else { @(".$key") }
} else {
    $null
}

try {
    if (-not (Test-Path -LiteralPath $Path)) {
        throw "Path not found: $Path"
    }
    $results = Get-ChildItem -LiteralPath $Path -Recurse -File -ErrorAction Stop |
    Where-Object { 
        if ($allowedExtensions) { 
            $allowedExtensions -contains $_.Extension.ToLowerInvariant()
        }
        else { 
            $true 
        } 
    } |
    Select-String -Pattern $Pattern -CaseSensitive:$CaseSensitive -ErrorAction Stop
    
    if ($results) {
        $results | ForEach-Object {
            $relativePath = $_.Path
            $lineNum = $_.LineNumber
            $line = $_.Line
            Write-Host "${relativePath}:${lineNum}:${line}"
        }
    }
    else {
        Write-Host "No matches found for: $Pattern"
    }
}
catch {
    Write-Host "Search error: $_" -ForegroundColor Red
    exit 1
}
