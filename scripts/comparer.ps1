<#
.SYNOPSIS
    Check that all sub-directories of a root folder have the same directory tree, and move the
    files that are not present in every sub-directory to a separate (empty) directory.

.DESCRIPTION
    1. Every immediate sub-directory (A, B, C, D ...) of RootPath is scanned recursively.
       All nested directories and files are identified by their path relative to that
       sub-directory (case-sensitive).
    2. For every relative path that is not present in ALL sub-directories, the script lists which
       sub-directories are missing it (console + log file next to this script).
    3. Every FILE that is missing in at least one other sub-directory is moved from
         RootPath\<Sub>\<rel>   to   DestPath\<Sub>\<rel>
       Intermediate directories are created as needed.

.PARAMETER RootPath
    Root directory whose sub-directories are compared.

.PARAMETER DestPath
    An existing, EMPTY directory that receives the moved files. The script fails otherwise.
    It must not be RootPath itself or located inside RootPath.

.EXAMPLE
    .\Compare-DirTrees.ps1 "D:\Data" "D:\Moved"
#>
param(
    [Parameter(Mandatory = $true, Position = 0, HelpMessage = "Root directory to scan")]
    [string]$RootPath,

    [Parameter(Mandatory = $true, Position = 1, HelpMessage = "Existing EMPTY directory for moved files")]
    [string]$DestPath
)

$ErrorActionPreference = 'Stop'

# ---- validate parameters (before anything is touched) ----
if (-not (Test-Path -LiteralPath $RootPath -PathType Container)) {
    throw "RootPath does not exist or is not a directory: $RootPath"
}
if (-not (Test-Path -LiteralPath $DestPath -PathType Container)) {
    throw "DestPath does not exist or is not a directory: $DestPath"
}
if (@(Get-ChildItem -LiteralPath $DestPath -Force).Count -gt 0) {
    throw "DestPath must be an empty directory, but it contains items: $DestPath"
}

$rootFull = (Resolve-Path -LiteralPath $RootPath).ProviderPath.TrimEnd('\', '/')
$destFull = (Resolve-Path -LiteralPath $DestPath).ProviderPath.TrimEnd('\', '/')
if ($destFull -eq $rootFull -or $destFull.StartsWith($rootFull + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
    throw "DestPath must not be RootPath or located inside RootPath."
}

# ---- log file: same folder as this script ----
$scriptDir = if ($PSScriptRoot) { $PSScriptRoot } else { (Get-Location).Path }
$logFile   = Join-Path $scriptDir ("DirCompare_{0:yyyyMMdd_HHmmss}.txt" -f (Get-Date))
New-Item -Path $logFile -ItemType File -Force | Out-Null

function Write-Log {
    param([string]$Text = "", [string]$Color = "")
    if ($Color) { Write-Host $Text -ForegroundColor $Color } else { Write-Host $Text }
    Add-Content -Path $logFile -Value $Text -Encoding UTF8
}

# ---- case-sensitive set of relative paths (dirs + files, recursive) ----
function Get-RelativeItems {
    param([string]$BasePath)

    $base = (Resolve-Path -LiteralPath $BasePath).ProviderPath.TrimEnd('\', '/')
    $set  = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::Ordinal)

    Get-ChildItem -LiteralPath $base -Recurse -Force -ErrorAction SilentlyContinue | ForEach-Object {
        $rel = $_.FullName.Substring($base.Length).TrimStart('\', '/')
        if ($_.PSIsContainer) { $rel = $rel + '\' }   # trailing \ marks a directory
        [void]$set.Add($rel)
    }
    return ,$set
}

$subDirs = @(Get-ChildItem -LiteralPath $rootFull -Directory -Force | Sort-Object Name)

Write-Log ("Scan time : {0:yyyy-MM-dd HH:mm:ss}" -f (Get-Date))
Write-Log "Root path : $rootFull"
Write-Log "Dest path : $destFull"
Write-Log "Log file  : $logFile"
Write-Log ("Sub-dirs  : {0} ({1})" -f $subDirs.Count, (($subDirs | ForEach-Object Name) -join ', '))
Write-Log "Matching  : case-sensitive, key = path relative to each sub-directory (trailing \ = directory)"
Write-Log ("=" * 70)

if ($subDirs.Count -lt 2) {
    Write-Log "Need at least 2 sub-directories to compare." Yellow
    exit 0
}

# ---- scan every sub-directory ----
$sets   = [ordered]@{}                                  # sub-dir name -> HashSet
$dirMap = @{}                                           # sub-dir name -> full path
$union  = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::Ordinal)

foreach ($d in $subDirs) {
    $s = Get-RelativeItems -BasePath $d.FullName
    $sets[$d.Name]   = $s
    $dirMap[$d.Name] = $d.FullName
    $union.UnionWith($s)
    Write-Log ("Scanned   : {0}  ({1} items)" -f $d.Name, $s.Count)
}
Write-Log ("Total distinct relative paths: {0}" -f $union.Count)
Write-Log ("-" * 70)

# ---- for each path, which sub-directories are missing it ----
$names      = @($sets.Keys)
$missingCnt = @{}
foreach ($n in $names) { $missingCnt[$n] = 0 }
$diffPaths  = 0
$fileDiffs  = New-Object System.Collections.Generic.List[string]   # relative FILE paths that are missing somewhere

foreach ($path in ($union | Sort-Object -CaseSensitive)) {
    $missing = @($names | Where-Object { -not $sets[$_].Contains($path) })
    if ($missing.Count -gt 0) {
        $diffPaths++
        foreach ($m in $missing) { $missingCnt[$m]++ }
        if (-not $path.EndsWith('\')) { $fileDiffs.Add($path) }
        Write-Log $path Yellow
        Write-Log ("    missing in: {0}" -f ($missing -join ', ')) Red
    }
}

# ---- summary of comparison ----
Write-Log ("=" * 70)
if ($diffPaths -eq 0) {
    Write-Log "All $($names.Count) sub-directories have identical trees." Green
}
else {
    Write-Log "Paths not present in every sub-directory: $diffPaths  (files: $($fileDiffs.Count))"
    foreach ($n in $names) {
        Write-Log ("  {0,-20} missing {1} path(s)" -f $n, $missingCnt[$n])
    }
}

# ---- move files that are missing in some other sub-directory ----
$moved  = 0
$failed = 0

if ($fileDiffs.Count -gt 0) {
    Write-Log ("=" * 70)
    Write-Log "Moving files that are missing in other sub-directories to: $destFull"

    foreach ($path in $fileDiffs) {
        foreach ($n in $names) {
            if (-not $sets[$n].Contains($path)) { continue }   # this sub-dir does not have the file

            $src = Join-Path $dirMap[$n] $path
            $dst = Join-Path (Join-Path $destFull $n) $path
            try {
                $dstDir = Split-Path -Parent $dst
                if (-not (Test-Path -LiteralPath $dstDir)) {
                    New-Item -Path $dstDir -ItemType Directory -Force | Out-Null
                }
                Move-Item -LiteralPath $src -Destination $dst
                $moved++
                Write-Log ("  MOVED  {0}  ->  {1}" -f $src, $dst)
            }
            catch {
                $failed++
                Write-Log ("  FAILED {0}  ({1})" -f $src, $_.Exception.Message) Red
            }
        }
    }
    Write-Log "Moved: $moved file(s), failed: $failed"
}
else {
    Write-Log "No files to move."
}

Write-Log "Log saved to: $logFile"
