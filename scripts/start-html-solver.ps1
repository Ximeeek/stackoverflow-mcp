# Adapted from Ximeeek/underc0de-mcp (MIT), copyright 2026 Ximeeek.
param(
    [ValidateRange(1024, 65535)][int]$Port = 8191,
    [string]$InstallDirectory = (Join-Path $env:LOCALAPPDATA 'stackoverflow-mcp\html-solver\v3.5.2'),
    [string]$ArchivePath,
    [switch]$PrepareOnly
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$version = '3.5.2'
$expectedHash = '309ABD7C821546325AE6C509B40D969C5E39034BE2314D21B3F5E0517FEDA7A7'
$baseUrl = "http://127.0.0.1:$Port"
function Read-HelperState {
    try {
        $state = Invoke-RestMethod -Uri "$baseUrl/" -TimeoutSec 2
        if ($state.msg -eq 'FlareSolverr is ready!' -and $state.version -eq $version) { return $state }
    } catch { }
    return $null
}

if (!$PrepareOnly -and (Read-HelperState)) {
    @{ endpoint = "$baseUrl/v1"; version = $version; reused = $true } | ConvertTo-Json -Compress
    return
}
if (![IO.Path]::IsPathRooted($InstallDirectory)) { throw 'InstallDirectory must be an absolute local path.' }
New-Item -ItemType Directory -Force -Path $InstallDirectory | Out-Null
$executable = Join-Path $InstallDirectory 'flaresolverr\flaresolverr.exe'
if (!(Test-Path -LiteralPath $executable -PathType Leaf)) {
    if (!$ArchivePath) {
        $ArchivePath = Join-Path $InstallDirectory 'flaresolverr-v3.5.2-windows.zip'
        if (!(Test-Path -LiteralPath $ArchivePath -PathType Leaf) -or (Get-FileHash -LiteralPath $ArchivePath -Algorithm SHA256).Hash -ne $expectedHash) {
            $partialArchive = $ArchivePath + '.' + [guid]::NewGuid().ToString('N') + '.partial'
            try {
                Invoke-WebRequest -UseBasicParsing -Uri 'https://github.com/FlareSolverr/FlareSolverr/releases/download/v3.5.2/flaresolverr_windows_x64.zip' -OutFile $partialArchive -TimeoutSec 100
                if ((Get-FileHash -LiteralPath $partialArchive -Algorithm SHA256).Hash -ne $expectedHash) { throw 'The helper archive failed its pinned SHA-256 check.' }
                Move-Item -LiteralPath $partialArchive -Destination $ArchivePath -Force
            } finally {
                if (Test-Path -LiteralPath $partialArchive -PathType Leaf) { Remove-Item -LiteralPath $partialArchive -Force }
            }
        }
    }
    if ((Get-FileHash -LiteralPath $ArchivePath -Algorithm SHA256).Hash -ne $expectedHash) { throw 'The helper release archive failed its pinned SHA-256 check.' }
    Expand-Archive -LiteralPath $ArchivePath -DestinationPath $InstallDirectory -Force
}
if (!(Test-Path -LiteralPath $executable -PathType Leaf)) { throw 'The verified release did not contain its expected executable.' }
if ($PrepareOnly) {
    @{ executable = $executable; version = $version; verifiedArchiveSha256 = $expectedHash } | ConvertTo-Json -Compress
    return
}
$settings = @{ HOST = '127.0.0.1'; PORT = "$Port"; HEADLESS = 'true'; LOG_LEVEL = 'warning'; LOG_HTML = 'false' }
$previous = @{}
try {
    foreach ($key in $settings.Keys) {
        $previous[$key] = [Environment]::GetEnvironmentVariable($key, 'Process')
        [Environment]::SetEnvironmentVariable($key, $settings[$key], 'Process')
    }
    $process = Start-Process -FilePath $executable -WorkingDirectory (Split-Path -Parent $executable) -WindowStyle Hidden -RedirectStandardOutput (Join-Path $InstallDirectory 'stdout.log') -RedirectStandardError (Join-Path $InstallDirectory 'stderr.log') -PassThru
} finally {
    foreach ($key in $previous.Keys) { [Environment]::SetEnvironmentVariable($key, $previous[$key], 'Process') }
}
$deadline = [DateTime]::UtcNow.AddSeconds(45)
while ([DateTime]::UtcNow -lt $deadline) {
    if (Read-HelperState) {
        @{ endpoint = "$baseUrl/v1"; version = $version; reused = $false; processId = $process.Id } | ConvertTo-Json -Compress
        return
    }
    $process.Refresh()
    if ($process.HasExited) { throw 'The local helper exited before becoming ready.' }
    Start-Sleep -Milliseconds 400
}
Stop-Process -Id $process.Id -ErrorAction SilentlyContinue
throw 'The local helper did not become ready within 45 seconds.'
