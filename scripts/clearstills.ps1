<#
.SYNOPSIS
    Flatten every directory named "stills" under a root path.

.DESCRIPTION
    Finds all sub-directories named "stills" at any depth below -Path.
    Moves everything inside each one into its parent directory,
    then deletes the (now empty) "stills" directory.

    Example: XXX/a/c/d/stills/* -> XXX/a/c/d/*

    Name conflicts:
      - dir vs dir   : contents are merged recursively
      - file vs file : skipped with a warning (use -Overwrite to replace)
      - file vs dir  : skipped with a warning
    A "stills" directory that still has content after conflicts is NOT deleted.

.PARAMETER Path
    Root directory to search.

.PARAMETER Overwrite
    Overwrite existing files in the parent directory on conflict.

.EXAMPLE
    .\Flatten-Stills.ps1 -Path "D:\data" -WhatIf    # preview only
    .\Flatten-Stills.ps1 -Path "D:\data"            # do it
#>
[CmdletBinding(SupportsShouldProcess)]
param(
    [Parameter(Mandatory, Position = 0)]
    [string]$Path,

    [switch]$Overwrite
)

$ErrorActionPreference = 'Stop'

if (-not (Test-Path -LiteralPath $Path -PathType Container)) {
    throw "Directory not found: $Path"
}
$root = (Resolve-Path -LiteralPath $Path).ProviderPath

$script:conflicts = 0

function Merge-Item {
    param($Source, [string]$DestDir)

    $dest = Join-Path $DestDir $Source.Name

    if (Test-Path -LiteralPath $dest) {
        $destItem = Get-Item -LiteralPath $dest -Force

        if ($Source.PSIsContainer -and $destItem.PSIsContainer) {
            # Merge directories recursively
            foreach ($child in @(Get-ChildItem -LiteralPath $Source.FullName -Force)) {
                Merge-Item -Source $child -DestDir $dest
            }
            if (-not (Get-ChildItem -LiteralPath $Source.FullName -Force)) {
                Remove-Item -LiteralPath $Source.FullName -Force
            }
            return
        }

        if ($Source.PSIsContainer -ne $destItem.PSIsContainer) {
            Write-Warning "Type conflict (file vs dir), skipped: $($Source.FullName)"
            $script:conflicts++
            return
        }

        if (-not $Overwrite) {
            Write-Warning "Already exists, skipped: $dest"
            $script:conflicts++
            return
        }
        Remove-Item -LiteralPath $dest -Force
    }

    Move-Item -LiteralPath $Source.FullName -Destination $dest -Force
}

# Deepest first, so nested "stills\stills" is handled before its parent.
$stillsDirs = Get-ChildItem -LiteralPath $root -Directory -Recurse -Force |
    Where-Object { $_.Name -ieq 'stills' } |
    Sort-Object { $_.FullName.Length } -Descending

$processed = 0
foreach ($dir in @($stillsDirs)) {
    if (-not (Test-Path -LiteralPath $dir.FullName)) { continue }

    $parent = $dir.Parent.FullName
    Write-Host "Processing: $($dir.FullName)"

    foreach ($item in @(Get-ChildItem -LiteralPath $dir.FullName -Force)) {
        Merge-Item -Source $item -DestDir $parent
    }

    $remaining = @(Get-ChildItem -LiteralPath $dir.FullName -Force)
    if ($remaining.Count -eq 0 -or $WhatIfPreference) {
        Remove-Item -LiteralPath $dir.FullName -Force
    }
    else {
        Write-Warning "Not empty, directory kept: $($dir.FullName)"
    }
    $processed++
}

Write-Host "Done. 'stills' directories processed: $processed, conflicts skipped: $script:conflicts"
