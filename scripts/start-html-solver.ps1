# Adapted from Ximeeek/underc0de-mcp (MIT), copyright 2026 Ximeeek.
param(
    [ValidateRange(1024, 65535)][int]$Port = 8191,
    [string]$InstallDirectory = (Join-Path $env:LOCALAPPDATA 'stackoverflow-mcp\html-solver\v3.5.2'),
    [string]$ArchivePath,
    [ValidateRange(1, 110000)][int]$LockTimeoutMs = 110000,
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
$completionMarker = Join-Path $InstallDirectory 'installed.json'
function Test-CompletedInstall {
    try {
        $installed = Get-Content -LiteralPath $completionMarker -Raw | ConvertFrom-Json
        return ($installed.version -eq $version -and $installed.archiveSha256 -eq $expectedHash -and (Test-Path -LiteralPath $executable -PathType Leaf) -and (Get-Item -LiteralPath $executable).Length -gt 0)
    } catch { return $false }
}
function Assert-InstallChild([string]$Candidate) {
    $root = [IO.Path]::GetFullPath($InstallDirectory).TrimEnd('\') + '\'
    $resolved = [IO.Path]::GetFullPath($Candidate)
    if (!$resolved.StartsWith($root, [StringComparison]::OrdinalIgnoreCase) -or $resolved -eq $root.TrimEnd('\')) { throw 'An installer cleanup path escaped its dedicated directory.' }
    return $resolved
}
if (!(Test-CompletedInstall)) {
    $lock = $null
    $lockDeadline = [DateTime]::UtcNow.AddMilliseconds($LockTimeoutMs)
    while (!$lock -and [DateTime]::UtcNow -lt $lockDeadline) {
        try { $lock = [IO.File]::Open((Join-Path $InstallDirectory 'install.lock'), [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None) }
        catch [IO.IOException] { Start-Sleep -Milliseconds 250 }
    }
    if (!$lock) { throw 'Another helper installation did not release its lock in time.' }
    try {
    if (!(Test-CompletedInstall)) {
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
    $staging = Assert-InstallChild (Join-Path $InstallDirectory ('.extract-' + [guid]::NewGuid().ToString('N')))
    $backup = $null
    $temporaryMarker = $null
    $hadCompletionMarker = Test-Path -LiteralPath $completionMarker -PathType Leaf
    $previousMarkerBytes = $null
    $targetInstalled = $false
    $installationCommitted = $false
    try {
        if ($hadCompletionMarker) { $previousMarkerBytes = [IO.File]::ReadAllBytes($completionMarker) }
        Expand-Archive -LiteralPath $ArchivePath -DestinationPath $staging -Force
        $stagedDirectory = Join-Path $staging 'flaresolverr'
        $stagedExecutable = Join-Path $stagedDirectory 'flaresolverr.exe'
        if (!(Test-Path -LiteralPath $stagedExecutable -PathType Leaf) -or (Get-Item -LiteralPath $stagedExecutable).Length -le 0) { throw 'The verified release did not contain its expected executable.' }
        $targetDirectory = Assert-InstallChild (Join-Path $InstallDirectory 'flaresolverr')
        if (Test-Path -LiteralPath $targetDirectory) {
            $backup = Assert-InstallChild (Join-Path $InstallDirectory ('.previous-' + [guid]::NewGuid().ToString('N')))
            Move-Item -LiteralPath $targetDirectory -Destination $backup
        }
        Move-Item -LiteralPath $stagedDirectory -Destination $targetDirectory
        $targetInstalled = $true
        $temporaryMarker = Assert-InstallChild (Join-Path $InstallDirectory ('.installed-' + [guid]::NewGuid().ToString('N') + '.json'))
        @{ version = $version; archiveSha256 = $expectedHash } | ConvertTo-Json -Compress | Set-Content -LiteralPath $temporaryMarker -Encoding UTF8
        Move-Item -LiteralPath $temporaryMarker -Destination $completionMarker -Force
        $installationCommitted = $true
        if ($backup -and (Test-Path -LiteralPath $backup)) { Remove-Item -LiteralPath (Assert-InstallChild $backup) -Recurse -Force }
    } catch {
        # Keep the previous runtime usable if publishing the new runtime or
        # completion marker fails. A committed install only needs cleanup.
        if (!$installationCommitted) {
            if (($targetInstalled -or ($backup -and (Test-Path -LiteralPath $backup))) -and (Test-Path -LiteralPath $targetDirectory)) {
                Remove-Item -LiteralPath (Assert-InstallChild $targetDirectory) -Recurse -Force
            }
            if ($backup -and (Test-Path -LiteralPath $backup)) {
                Move-Item -LiteralPath (Assert-InstallChild $backup) -Destination (Assert-InstallChild $targetDirectory)
            }
            if ($null -ne $previousMarkerBytes) {
                [IO.File]::WriteAllBytes((Assert-InstallChild $completionMarker), $previousMarkerBytes)
            } elseif (!$hadCompletionMarker -and (Test-Path -LiteralPath $completionMarker -PathType Leaf)) {
                Remove-Item -LiteralPath (Assert-InstallChild $completionMarker) -Force
            }
        }
        throw
    } finally {
        if ($temporaryMarker -and (Test-Path -LiteralPath $temporaryMarker)) { Remove-Item -LiteralPath (Assert-InstallChild $temporaryMarker) -Force -ErrorAction SilentlyContinue }
        if (Test-Path -LiteralPath $staging) { Remove-Item -LiteralPath (Assert-InstallChild $staging) -Recurse -Force -ErrorAction SilentlyContinue }
    }
    }
    } finally { $lock.Dispose() }
}
if (!(Test-CompletedInstall)) { throw 'The verified helper installation did not complete.' }
if ($PrepareOnly) {
    @{ executable = $executable; version = $version; verifiedArchiveSha256 = $expectedHash } | ConvertTo-Json -Compress
    return
}
$helperProfile = Join-Path $InstallDirectory "profiles\port-$Port"
$helperRoaming = Join-Path $helperProfile 'AppData\Roaming'
$helperLocal = Join-Path $helperProfile 'AppData\Local'
New-Item -ItemType Directory -Force -Path $helperRoaming, $helperLocal | Out-Null
$settings = @{ USERPROFILE = $helperProfile; APPDATA = $helperRoaming; LOCALAPPDATA = $helperLocal; HOST = '127.0.0.1'; PORT = "$Port"; HEADLESS = 'true'; LOG_LEVEL = 'warning'; LOG_HTML = 'false' }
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
