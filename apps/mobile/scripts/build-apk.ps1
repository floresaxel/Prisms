<#
.SYNOPSIS
Build the signed Android app and offer it to your phone.

.DESCRIPTION
Builds in WSL (see ../README.md, "Building on Windows"), signs the app with your
own key, and puts it where the phone gateway hands it out:
http://localhost:8787/phone. A phone that has the app already installs this one
over it and keeps everything on it.

The key is made on the first run and kept in ~/.prisms/phone, outside the repo.
Android only updates an app with one signed by the same key. If the key is lost,
the app has to be uninstalled on the phone before a new one can be installed.

.EXAMPLE
pwsh apps/mobile/scripts/build-apk.ps1
pwsh apps/mobile/scripts/build-apk.ps1 -Abis arm64-v8a   # quicker, for a 64-bit phone only
#>
param(
  # comma-separated; "default" is every phone plus the emulator
  [string]$Abis = 'default',
  [string]$Distro = 'Ubuntu'
)
$ErrorActionPreference = 'Stop'

function ConvertTo-WslPath([string]$Path) { '/mnt/' + $Path.Substring(0, 1).ToLower() + ($Path.Substring(2) -replace '\\', '/') }

$repo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..'))
$phone = Join-Path $HOME '.prisms\phone'
[void](New-Item -ItemType Directory -Force -Path $phone)
$apk = Join-Path $phone 'prisms.apk'
$next = Join-Path $phone 'prisms.next.apk'

$script = ConvertTo-WslPath (Join-Path $PSScriptRoot 'wsl-android-build.sh')
$build = "mkdir -p ~/bin && tr -d '\r' < '$script' > ~/bin/prisms-android-build.sh && bash ~/bin/prisms-android-build.sh '$(ConvertTo-WslPath $repo)' release '$Abis' '$(ConvertTo-WslPath $next)' '$(ConvertTo-WslPath $phone)'"
Write-Host 'Building (a few minutes; the very first time much longer)…' -ForegroundColor Cyan
wsl -d $Distro -- bash -c $build
if ($LASTEXITCODE -ne 0) { throw 'The build failed. What went wrong is above.' }

# only a finished build replaces the one phones can download
Move-Item -LiteralPath $next -Destination $apk -Force
Write-Host ''
Write-Host ("Done: $apk ({0:N0} MB)" -f ((Get-Item -LiteralPath $apk).Length / 1MB)) -ForegroundColor Green
Write-Host 'On the phone, open the page that http://localhost:8787/phone shows, and download it there.'
