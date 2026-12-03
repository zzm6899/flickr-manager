$ErrorActionPreference = 'Stop'

$node = Join-Path $PSScriptRoot 'runtime\node.exe'
if (-not (Test-Path -LiteralPath $node -PathType Leaf)) {
    $node = (Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue |
        Select-Object -First 1).Source
}
if (-not $node) {
    Write-Host 'Install Node.js 22 or newer, or add runtime\node.exe to the Flickr Manager folder.'
    Write-Host 'Download Node.js from https://nodejs.org/en/download'
    exit 1
}

$version = & $node --version
if ($LASTEXITCODE -ne 0 -or $version -notmatch '^v(\d+)\.' -or [int]$Matches[1] -lt 22) {
    Write-Host "Flickr Manager requires Node.js 22 or newer. Found: $version"
    exit 1
}

# Exit code 75 means an update was installed: start the new version without opening another tab.
$server = Join-Path $PSScriptRoot 'flickr-server.mjs'
$extra = @('--open')
do {
    & $node $server @extra
    $code = $LASTEXITCODE
    $extra = @()
    if ($code -eq 75) { Write-Host 'Restarting Flickr Manager after the update...' }
} while ($code -eq 75)
exit $code
