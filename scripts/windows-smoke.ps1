# Runs on the Windows executor against the unpacked package. Usage: windows-smoke.ps1 <dist\windows-amd64>
# 1. crimson.exe --selftest prints SELFTEST OK (shell + Scout + Ledger; WebView2 is present on the executor).
# 2. The config files written by the run are readable only by their owner (icacls).
param([Parameter(Mandatory = $true)][string]$Dir)
$ErrorActionPreference = 'Stop'
$home_ = Join-Path $env:TEMP ("cl-smoke-" + [guid]::NewGuid())
New-Item -ItemType Directory $home_ | Out-Null
$env:CRIMSON_LEDGER_HOME = $home_
foreach ($old in 'crimson-ledger.exe', 'crimson-scout.exe', 'lib') {
    if (Test-Path (Join-Path $Dir $old)) { Write-Error "$old must not be built any more (single crimson.exe since 1.3.0)" }
}
$app = 'crimson'
# crimson.exe is linked with -H=windowsgui (no console). Start-Process passes redirected handles
# (STARTF_USESTDHANDLES), which a GUI-subsystem process inherits, so stdout and the exit code still reach us.
$p = Start-Process -FilePath (Join-Path $Dir "$app.exe") -ArgumentList '--selftest' -Wait -PassThru `
    -RedirectStandardOutput "$home_\$app.out" -RedirectStandardError "$home_\$app.err"
$out = Get-Content "$home_\$app.out" -Raw
if ($p.ExitCode -ne 0 -or $out -notmatch 'SELFTEST OK') {
    Write-Error "$app selftest failed (exit $($p.ExitCode)): $out $(Get-Content "$home_\$app.err" -Raw)"
}
Write-Host "$app : SELFTEST OK"
foreach ($f in Get-ChildItem $home_ -Filter *.json) {
    $acl = (icacls $f.FullName) -join "`n"
    if ($acl -match 'Everyone|BUILTIN\\Users') { Write-Error "$($f.Name) is readable by others:`n$acl" }
}
Write-Host 'windows-smoke OK'
