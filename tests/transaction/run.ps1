# Windows PowerShell 5 / PowerShell 7. Builds two throwaway *test* binaries only.
param([string]$Sdk, [string[]]$Scenarios = @('success', 'legacy', 'early-exit', 'locked', 'readonly', 'concurrent', 'wrong-version', 'untrusted', 'foreign', 'stale', 'cancelled'))
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path -LiteralPath "$PSScriptRoot\..\..").Path
if (!$Sdk) { $Sdk = "$repo\.local\publication\sdk\dotnet.exe" }
$homeDir = "$repo\.local\v130\transaction"
$run = "$homeDir\runs\$([guid]::NewGuid().ToString('N'))"
foreach ($p in @('.local','v130','transaction','runs')) {
    $d = if ($p -eq '.local') { "$repo\$p" } else { "$d\$p" }
    if (([IO.Directory]::CreateDirectory($d).Attributes -band 1024)) { throw 'Reparse path' }
}
foreach ($p in @('temp','home','app','local','nuget','cache','plugins','scratch','bundle','feed')) {
    if (([IO.Directory]::CreateDirectory("$homeDir\$p").Attributes -band 1024)) { throw 'Reparse path' }
}
$env:DOTNET_ROOT = Split-Path -Parent $Sdk
$env:DOTNET_CLI_HOME = $env:USERPROFILE = "$homeDir\home"
$env:LOCALAPPDATA = "$homeDir\local"
$env:APPDATA = "$homeDir\app"
$env:TEMP = $env:TMP = "$homeDir\temp"
$env:NUGET_PACKAGES = "$homeDir\nuget"
$env:NUGET_HTTP_CACHE_PATH = "$homeDir\cache"
$env:NUGET_PLUGINS_CACHE_PATH = "$homeDir\plugins"
$env:NUGET_SCRATCH = "$homeDir\scratch"
$env:DOTNET_BUNDLE_EXTRACT_BASE_DIR = "$homeDir\bundle"
$env:DOTNET_NOLOGO = $env:DOTNET_CLI_TELEMETRY_OPTOUT = $env:DOTNET_SKIP_FIRST_TIME_EXPERIENCE = $env:DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE = '1'
$env:DOTNET_CLI_DO_NOT_USE_MSBUILD_SERVER = '1'
$env:MSBUILDDISABLENODEREUSE = '1'
$app = [string]::Concat([char]0x0053,[char]0x0043,[char]0x65e5,[char]0x5fd7,[char]0x5206,[char]0x6790,[char]0x5668) + '.exe'
$renamed = [string]::Concat([char]0x6d4b,[char]0x8bd5,' ',[char]0x65e5,[char]0x5fd7) + '.exe'
$log = [string]::Concat([char]0x6837,[char]0x672c,' ',[char]0x7a7a,[char]0x683c) + '.md'
Write-Output "Test root: $run"
& node "$PSScriptRoot\fixtures.mjs" $Sdk $run
if ($LASTEXITCODE -ne 0) { throw 'Signed fixture build failed' }
function Digest($p) { (Get-FileHash -LiteralPath $p -Algorithm SHA256).Hash }
function WaitFile($path) {
    $until = [DateTime]::UtcNow.AddSeconds(15)
    while (!(Test-Path -LiteralPath $path -PathType Leaf)) {
        if ([DateTime]::UtcNow -gt $until) { throw "Missing $path" }
        Start-Sleep -Milliseconds 70
    }
}
$hash1 = Digest "$run\v1\$app"
$hash2 = Digest "$run\v2\$app"
[IO.Directory]::CreateDirectory("$run\other") | Out-Null
[IO.File]::Copy("$run\v1\$app", "$run\other\$renamed")
foreach ($case in $Scenarios) {
    if ($case -notin @('success','legacy','early-exit','locked','readonly','concurrent','wrong-version','untrusted','foreign','stale','cancelled')) { throw 'invalid case' }
    $dir = "$run\$case"
    [IO.Directory]::CreateDirectory($dir) | Out-Null
    $exe = "$dir\$renamed"
    if ($case -eq 'legacy') {
        $key = [guid]::NewGuid().ToString('N')
        $helper = "$dir\.sc-helper-$key.exe"
        [IO.File]::Copy("$run\v1\$app", $helper)
        [IO.File]::Copy("$run\v2\$app", $exe)
    } else { [IO.File]::Copy("$run\v1\$app", $exe) }
    [IO.File]::Copy("$repo\README.md", "$dir\$log")
    $logHash = Digest "$dir\$log"
    if ($case -eq 'readonly') { [IO.File]::SetAttributes($exe, [IO.FileAttributes]::ReadOnly) }
    $lock = $other = $null
    try {
        if ($case -eq 'locked') { $lock = [IO.File]::OpenRead($exe) }
        if ($case -eq 'concurrent') {
            $other = Start-Process -FilePath $exe -ArgumentList 'hold' -WorkingDirectory $run -PassThru
            WaitFile "$dir\holding.result"
        }
        if ($case -eq 'legacy') {
            $client = Start-Process -FilePath $helper -ArgumentList 'legacy',$key -WorkingDirectory $run -PassThru
        } else { $client = Start-Process -FilePath $exe -WorkingDirectory $run -PassThru }
        if (!$client.WaitForExit(30000) -or $client.ExitCode -ne 0) { throw "parent $case exit $($client.ExitCode)" }
        if ($case -in @('success','legacy','locked')) {
            if ($case -eq 'legacy') { WaitFile "$dir\received.result" }
            else { WaitFile "$dir\committed.result" }
            WaitFile "$dir\started.result"
            WaitFile "$dir\confirmed.result"
            WaitFile "$dir\clean.result"
            if ((Test-Path -LiteralPath "$dir\warning.result") -ne ($case -eq 'locked')) { throw "Unexpected warning state: $case" }
        }
        elseif ($case -eq 'early-exit') { WaitFile "$dir\early-exit.result" }
        else { WaitFile "$dir\rejected.result" }
        $expected = if ($case -in @('success','legacy','early-exit')) { $hash2 } else { $hash1 }
        if ([IO.Directory]::GetFiles($dir,'.sc-backup-*').Length -or [IO.Directory]::GetFiles($dir,'*.recovery.txt').Length) { throw "Unexpected backup or report: $case" }
        if ([IO.Directory]::GetFiles($dir,'.sc-*').Length -or [IO.Directory]::GetFiles($dir,'error-*.result').Length -or (Test-Path -LiteralPath "$dir\ui-blocked.result")) { throw "Unexpected transaction artifact: $case" }
        if ((Digest $exe) -ne $expected -or (Digest "$run\other\$renamed") -ne $hash1 -or (Digest "$dir\$log") -ne $logHash) { throw "wrong file $case" }
        if ($other -and (!$other.WaitForExit(10000) -or $other.ExitCode -ne 0)) { throw 'other instance failed' }
        Write-Output "PASS: $case"
    } finally { if ($lock) { $lock.Dispose() } }
}
