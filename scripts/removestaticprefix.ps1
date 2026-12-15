<#
.SYNOPSIS
    Remove the "static-" prefix from file names under a directory.

.DESCRIPTION
    Scans all files under -Path (recursively by default).
    For each file whose name starts with "static-", renames it by
    stripping that prefix. If a file with the new name already exists
    in the same directory, the file is left untouched and a warning
    is printed.

.PARAMETER Path
    Root directory to scan.

.PARAMETER NoRecurse
    Only scan the top-level directory, not sub-directories.

.EXAMPLE
    .\Remove-StaticPrefix.ps1 -Path "D:\data" -WhatIf   # preview only
    .\Remove-StaticPrefix.ps1 -Path "D:\data"
#>
[CmdletBinding(SupportsShouldProcess)]
param(
    [Parameter(Mandatory, Position = 0)]
    [string]$Path,

    [switch]$NoRecurse
)

$ErrorActionPreference = 'Stop'

if (-not (Test-Path -LiteralPath $Path -PathType Container)) {
    throw "Directory not found: $Path"
}

$prefix = 'static-'

$gci = @{ LiteralPath = $Path; File = $true; Force = $true }
if (-not $NoRecurse) { $gci.Recurse = $true }

$files = @(Get-ChildItem @gci |
    Where-Object { $_.Name.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) })

$renamed = 0
$skipped = 0

foreach ($file in $files) {
    $newName = $file.Name.Substring($prefix.Length)

    if ([string]::IsNullOrWhiteSpace($newName)) {
        Write-Warning "New name would be empty, skipped: $($file.FullName)"
        $skipped++
        continue
    }

    $target = Join-Path $file.DirectoryName $newName
    if (Test-Path -LiteralPath $target) {
        Write-Warning "Name conflict, skipped: $($file.FullName) -> $newName already exists"
        $skipped++
        continue
    }

    Rename-Item -LiteralPath $file.FullName -NewName $newName
    Write-Host "Renamed: $($file.FullName) -> $newName"
    $renamed++
}

Write-Host "Done. Matched: $($files.Count), renamed: $renamed, skipped: $skipped"