#Requires -Version 7.0
<#
.SYNOPSIS
One click from a cold machine to Prisms running at http://localhost:5173, with
no network needed.

.DESCRIPTION
Opens a small status window and brings the local dev stack up in order,
turning each part green as it answers:

  Project files > Docker (WSL) > Database > Migrations > PowerSync > API > Web app
  > Phone app

The last one is the gateway the Android app syncs through on your Wi-Fi; its row
opens the page that puts the app on a phone. It is an extra: when it can't start,
its row says why and the site comes up all the same.

Once all of it is up the window says so and shows a clickable link to the
site. It keeps watching after that, so a part that dies turns red instead of
the window going on claiming the stack is up.

The web app is served BUILT: `vite build` once, then `vite preview`. A page load
is then a handful of cached files (data on screen in well under a second)
instead of the dev server's ~200 modules compiled on demand out of OneDrive
(8 s on the first load after a start, 1.5 s on every one after). The build is
redone only when what it is made from has changed. Pass -Dev for the Vite dev
server and its hot reload while working on the app.

The site shows EVERY active branch, not just what this checkout has checked
out. The servers run from a tree of their own beside the repo (prisms-preview):
origin/main with each local branch that has unmerged work and a commit in the
last few days (-ActiveDays, default 3) merged on top, newest first. wip/*
branches are snapshots and are left out, and so is a branch whose GitHub PR
was closed or merged at its current tip (asked of gh once a minute). When two branches conflict, the one
committed to last goes in and the other is left out (the Code row names it);
a conflict only in tests or docs, which the site never runs, keeps neither out. While the window is open it watches for
commits: a few seconds after one lands, on any branch, in any worktree, the
tree is merged again and whatever changed is rebuilt and restarted. No checkout
anyone works in is ever touched. -CheckoutOnly (or -Dev) serves this checkout
as it is instead. Two things still come from this checkout, not the tree: the
compose files and PowerSync's sync rules, since the containers belong to it.

Closing the window asks whether to stop the stack or leave it running. Only
what a launch of THIS script started is ever stopped: an API or web server
that some terminal already had running shows as "already running" and is left
alone.

Everything is local, so Docker images, node_modules and the pnpm store must
already be on the machine. Run `pnpm install` once while online.

The traps it handles (the Android script, apps/mobile/scripts/dev-android.ps1,
found most of them first):
  * WSL idles out and takes Docker with it, so the distro is pinned for as long
    as the stack runs.
  * After the PC sleeps, WSL's VM can be left wedged: every `wsl` call hangs,
    then fails with HCS_E_CONNECTION_TIMEOUT. A command is asked of the distro
    first; if it doesn't answer, WSL is shut down once and asked again, and
    only then is the start given up on, saying so.
  * Windows can reach a container's port a beat after `docker ps` calls it
    healthy, so readiness is judged from the Windows side.
  * The API is a HOST process on :3001 (compose's `api` is a stub on :3002). It
    gets the dev stack's PowerSync key in its environment, because the
    gitignored .env carries prod-derived values this PowerSync rejects.
  * PowerSync reads the schema once, when it boots, so a running one is
    restarted after a migration that actually applied something.
  * The web server must be on :5173 exactly (the origin auth trusts), so it
    fails loudly instead of drifting to :5174.
  * A web server this launcher started is started over when it is the wrong
    kind (dev vs built) or the bundle under it was just rebuilt, so the page
    is never an older build than the source.
  * The repo lives in OneDrive, which can leave files online-only and then stop
    handing them over. Those are fetched up front, and a OneDrive that is not
    serving them is named plainly instead of surfacing later as a read error.
  * No global pnpm: each package.json script is run the way `pnpm run` would,
    from the repo's own node_modules\.bin. A packaged app such as Claude
    Desktop gets a private copy of AppData, so a pnpm installed from inside it
    does not exist for anything launched from the desktop.

Logs and launcher state live in ~\.prisms\dev-stack: outside OneDrive, and
outside AppData for the same packaged-app reason.

.EXAMPLE
pwsh scripts/prisms-stack.ps1 -InstallShortcut   # put a "Prisms" shortcut on the desktop
pwsh scripts/prisms-stack.ps1                    # the status window (what the shortcut opens)
pwsh scripts/prisms-stack.ps1 -NoGui             # the same, reported in this console
pwsh scripts/prisms-stack.ps1 -Dev               # the Vite dev server (hot reload) instead of the built app
pwsh scripts/prisms-stack.ps1 -Stop              # stop whatever an earlier launch started
pwsh scripts/prisms-stack.ps1 -Update -NoGui     # update to the newest main on GitHub, then start

The window's Update button pulls the newest main from GitHub (fast-forward
only: it declines, saying why, if there are uncommitted changes or the
checkout is on a branch that isn't merged yet), reinstalls packages when they
changed, then starts the stack, which rebuilds the web app and runs any new
migrations.
#>
[CmdletBinding()]
param(
  # report in this console instead of opening the status window
  [switch]$NoGui,
  # stop whatever an earlier launch started, then exit
  [switch]$Stop,
  # (re)create the "Prisms" desktop shortcut, then exit
  [switch]$InstallShortcut,
  # serve the web app from the Vite dev server (hot reload) instead of a build
  [switch]$Dev,
  # update to the newest main on GitHub first (what the window's Update button does)
  [switch]$Update,
  # serve this checkout as it is, instead of main + every active branch
  [switch]$CheckoutOnly,
  # a branch counts as active while its last commit is at most this many days old
  [int]$ActiveDays = 3,
  [string]$Distro = 'Ubuntu'
)

$script:ScriptPath = $PSCommandPath
# The checkout this copy of the script sits in: the main one, a worktree, or the
# build tree. -CheckoutOnly and -Dev serve it.
$script:Checkout = Split-Path -Parent $PSScriptRoot
# The repo's MAIN checkout, wherever this copy runs from. The containers, the
# .env, the git commands and the build tree all hang off that one place, so a
# launcher started from a worktree or from the build tree runs the same stack.
$script:RepoRoot = $script:Checkout
try {
  $common = & git.exe -C $PSScriptRoot rev-parse --path-format=absolute --git-common-dir 2>$null
  if ($LASTEXITCODE -eq 0 -and $common -and (Split-Path -Leaf $common) -eq '.git') {
    $script:RepoRoot = [IO.Path]::GetFullPath((Split-Path -Parent $common))
  }
} catch { }
$script:WindowTitle = 'Prisms · dev stack'

# ── the engine ────────────────────────────────────────────────────────────────
# Everything that touches the stack. It runs on a worker thread so the window
# stays responsive, which is why it is one scriptblock: the worker gets its
# text, and this script dot-sources it as well (for -Stop and the close prompt).
# All of it talks through the synchronized `$sync` table and nothing else.
$Engine = {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'

  function Write-StackLog([string]$Text) {
    try {
      [IO.File]::AppendAllText((Join-Path $sync.LogDir 'launcher.log'),
        ('{0:yyyy-MM-dd HH:mm:ss}  {1}{2}' -f (Get-Date), $Text, [Environment]::NewLine))
    } catch { }
  }

  # Rows are REPLACED, never edited, so the window can never read half a change.
  function Set-Row([string]$Key, [string]$State, [string]$Detail = '') {
    $old = $sync.Rows[$Key]
    if ($old -and $old.State -eq $State -and $old.Detail -eq $Detail) { return }
    $sync.Rows[$Key] = @{ State = $State; Detail = $Detail }
    $sync.Version++
    Write-StackLog ('{0,-8} {1,-8} {2}' -f $Key, $State, $Detail)
  }

  function Set-Phase([string]$Phase, [string]$Message = '') {
    $sync.Phase = $Phase
    $sync.Message = $Message
    $sync.Version++
    Write-StackLog "phase    $Phase  $Message"
  }

  # A step that fails names its row, so the window can mark the one that broke.
  function Stop-Step([string]$Key, [string]$Message) {
    $ex = [Exception]::new($Message)
    $ex.Data['row'] = $Key
    throw $ex
  }

  # Stop pressed (or the window closed) mid-start: every wait checks this.
  function Assert-Running {
    if ($sync.Cancel) { throw [OperationCanceledException]::new('cancelled') }
  }

  # The condition must emit ONLY its verdict — any stray output reads as true.
  function Wait-Until([scriptblock]$Condition, [int]$TimeoutSec, [int]$EveryMs = 1000) {
    $until = (Get-Date).AddSeconds($TimeoutSec)
    while ($true) {
      Assert-Running
      if (& $Condition) { return $true }
      if ((Get-Date) -gt $until) { return $false }
      Start-Sleep -Milliseconds $EveryMs
    }
  }

  # Through cmd.exe with no window and the output in $Log. `/s` strips the
  # outer quotes, so the command keeps its own quoting intact.
  function Start-Hidden([string]$Command, [string]$Log, [hashtable]$Environment = @{}, [string]$WorkingDirectory = $sync.Repo) {
    $psi = [Diagnostics.ProcessStartInfo]::new($env:ComSpec)
    $psi.Arguments = '/d /s /c "' + $Command + ' > "' + $Log + '" 2>&1"'
    $psi.WorkingDirectory = $WorkingDirectory
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    foreach ($k in $Environment.Keys) {
      if ($null -eq $Environment[$k]) { [void]$psi.Environment.Remove($k) }
      else { $psi.Environment[$k] = [string]$Environment[$k] }
    }
    [Diagnostics.Process]::Start($psi)
  }

  function Get-ProcessRecord([Diagnostics.Process]$Process) {
    @{ Pid = $Process.Id; Start = $Process.StartTime.ToUniversalTime().Ticks }
  }

  # Is this still the process we started? A pid on its own can be reused by
  # Windows, so its start time has to match as well.
  function Test-Alive($Record) {
    if (-not $Record -or -not $Record.Pid) { return $false }
    $p = Get-Process -Id ([int]$Record.Pid) -ErrorAction SilentlyContinue
    if (-not $p) { return $false }
    try { [math]::Abs($p.StartTime.ToUniversalTime().Ticks - [int64]$Record.Start) -lt (2 * [TimeSpan]::TicksPerSecond) } catch { $false }
  }

  # The whole tree: cmd > pnpm > tsx/vite > node all have to go.
  function Stop-Tree([int]$Id) {
    & (Join-Path $env:SystemRoot 'System32\taskkill.exe') /PID $Id /T /F *> $null
  }

  # A short command run to completion. Its output is returned and also lands in
  # the launcher log; -Quiet keeps routine polls out of the log unless they fail.
  function Invoke-Logged([string]$Command, [int]$TimeoutSec = 120, [hashtable]$Environment = @{}, [string]$WorkingDirectory = $sync.Repo, [switch]$Quiet) {
    $tmp = Join-Path $sync.LogDir ('.run-{0}.tmp' -f [guid]::NewGuid().ToString('N').Substring(0, 8))
    $proc = Start-Hidden $Command $tmp $Environment $WorkingDirectory
    $until = (Get-Date).AddSeconds($TimeoutSec)
    $timedOut = $false
    while (-not $proc.WaitForExit(250)) {
      if ($sync.Cancel -or (Get-Date) -gt $until) { Stop-Tree $proc.Id; $timedOut = $true; break }
    }
    $out = ''
    try { $out = ([IO.File]::ReadAllText($tmp) -replace "`0", '').Trim() } catch { }
    try { [IO.File]::Delete($tmp) } catch { }
    $code = $timedOut ? -1 : $proc.ExitCode
    if (-not $Quiet -or $code -ne 0) {
      $body = $out ? [Environment]::NewLine + ($out -replace '(?m)^', '           ') : ''
      Write-StackLog ("run      $Command  [exit $code]" + $body)
    }
    Assert-Running
    @{ Code = $code; Out = $out }
  }

  # A package.json script, run the way `pnpm run` would: from the package's
  # folder, with its node_modules\.bin (then the root's) first on PATH. No
  # global pnpm needed, which matters here: a packaged app (Claude Desktop is
  # one) keeps a private copy of AppData, so a pnpm installed from inside one
  # is invisible to everything launched from the desktop.
  # From $sync.Src: the build tree, or this checkout under -CheckoutOnly / -Dev.
  function Get-PackageScript([string]$Key, [string]$Dir, [string]$Name, [string]$ExtraArgs = '') {
    $pkgDir = Join-Path $sync.Src $Dir
    $script = $null
    try { $script = ([IO.File]::ReadAllText((Join-Path $pkgDir 'package.json')) | ConvertFrom-Json).scripts.$Name } catch { }
    if (-not $script) { Stop-Step $Key "$Dir\package.json has no `"$Name`" script." }
    @{
      Command = $ExtraArgs ? "$script $ExtraArgs" : $script
      Dir     = $pkgDir
      Path    = (Join-Path $pkgDir 'node_modules\.bin') + ';' + (Join-Path $sync.Src 'node_modules\.bin') + ';' + $env:Path
    }
  }

  function Get-WslCommand([string]$Rest) {
    'wsl.exe -d ' + $sync.Distro + ' --cd "' + $sync.Repo + '" -e ' + $Rest
  }

  # Both loopbacks: Postgres and PowerSync answer on 127.0.0.1, while Vite may
  # bind only ::1 when it resolves `localhost`.
  function Test-Port([int]$Port) {
    foreach ($ip in [Net.IPAddress]::Loopback, [Net.IPAddress]::IPv6Loopback) {
      $client = [Net.Sockets.TcpClient]::new($ip.AddressFamily)
      try { if ($client.ConnectAsync($ip, $Port).Wait(500) -and $client.Connected) { return $true } }
      catch { }
      finally { $client.Dispose() }
    }
    $false
  }

  function Get-HttpStatus([string]$Url, [int]$TimeoutSec = 5) {
    try { [int](Invoke-WebRequest -Uri $Url -TimeoutSec $TimeoutSec -NoProxy -SkipHttpErrorCheck -ErrorAction Stop).StatusCode }
    catch { 0 }
  }

  function Get-PortOwner([int]$Port) {
    try {
      $c = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction Stop | Select-Object -First 1
      $p = Get-Process -Id $c.OwningProcess -ErrorAction Stop
      '{0} (pid {1})' -f $p.ProcessName, $p.Id
    } catch { 'another program' }
  }

  # Ports Windows has set aside: Hyper-V/WinNAT reserve blocks of 100 at boot,
  # anywhere in the dynamic range (all of 1024+ on some machines). Nothing can
  # listen inside one, not even WSL's relay for a container that is up and
  # healthy, so a stack port in one never answers. Empty when netsh can't say.
  function Get-ReservedRanges {
    $ranges = [Collections.Generic.List[object]]::new()
    foreach ($family in 'ipv4', 'ipv6') {
      $out = ''
      try { $out = (& netsh.exe interface $family show excludedportrange protocol=tcp 2>$null) -join "`n" } catch { }
      foreach ($m in [regex]::Matches($out, '(?m)^\s*(\d+)\s+(\d+)')) {
        $ranges.Add(@{ Start = [int]$m.Groups[1].Value; End = [int]$m.Groups[2].Value })
      }
    }
    , $ranges
  }

  function Get-ReservedRange([int]$Port, $Ranges = (Get-ReservedRanges)) {
    foreach ($r in $Ranges) { if ($Port -ge $r.Start -and $Port -le $r.End) { return $r } }
  }

  function Get-ReservedText([string]$Key, [int]$Port, $Range) {
    $span = $Range.Start -eq $Range.End ? "port $Port" : "ports $($Range.Start)–$($Range.End)"
    Write-StackLog ("ports    Windows reserves $span (netsh interface ipv4 show excludedportrange protocol=tcp). " +
      'Fix, as admin: netsh int ipv4 set dynamicport tcp start=49152 num=16384; ' +
      'netsh int ipv6 set dynamicport tcp start=49152 num=16384; wsl --shutdown; net stop winnat; net start winnat')
    "Windows has reserved $span, so $($sync.Labels[$Key]) can't use :$Port. " +
    'In an admin terminal: netsh int ipv4 set dynamicport tcp start=49152 num=16384, then net stop winnat and net start winnat.'
  }

  # Before anything starts, a stack port inside a reserved range fails its own
  # row by name, instead of minutes later as a service that "didn't come up".
  # A port that already answers is left alone: whatever holds it got in first.
  function Assert-PortsUnreserved {
    $ranges = Get-ReservedRanges
    if (-not $ranges.Count) { return }
    $ports = [ordered]@{ db = $sync.DbPort; sync = $sync.SyncPort; api = $sync.ApiPort; web = $sync.WebPort }
    foreach ($key in $ports.Keys) {
      $range = Get-ReservedRange $ports[$key] $ranges
      if ($range -and -not (Test-Port $ports[$key])) { Stop-Step $key (Get-ReservedText $key $ports[$key] $range) }
    }
  }

  # A service that never answered: a port reserved since the pre-flight is
  # the likelier story than the service itself, so that is checked first.
  function Stop-NoAnswer([string]$Key, [int]$Port, [string]$Message) {
    $range = Get-ReservedRange $Port
    Stop-Step $Key ($range ? (Get-ReservedText $Key $Port $range) : $Message)
  }

  function Get-LastLine([string]$Text) {
    $lines = @($Text -split "`r?`n" | ForEach-Object { ($_ -replace '\x1b\[[0-9;?]*[A-Za-z]', '').Trim() } | Where-Object { $_ })
    if (-not $lines.Count) { return '' }
    $line = $lines[-1]
    $line.Length -gt 160 ? $line.Substring(0, 157) + '…' : $line
  }

  # Why did a server die? Its log knows; this puts the usual answers into words.
  function Get-FailureReason([string]$Log) {
    $text = ''
    try { $text = [IO.File]::ReadAllText($Log) } catch { }
    Get-FailureText $text
  }

  function Get-FailureText([string]$Text) {
    if ($Text -match 'cloud file provider|cloud operation|UNKNOWN: unknown error, read|EIO: i/o error') {
      return "OneDrive isn't handing over files it needs. Make sure OneDrive is running, then try again."
    }
    if ($Text -match 'EADDRINUSE|is already in use') { return 'its port is already in use.' }
    $last = Get-LastLine $Text
    $last ? "it stopped with: $last" : 'it stopped before answering.'
  }

  # webMode is which web server `web` is: 'build' or 'dev'. A state file from
  # before there were two kinds has none, which reads as "not what is wanted".
  function Save-StackState {
    $o = $sync.Owned
    $json = [ordered]@{ pin = $o.pin; api = $o.api; web = $o.web; webMode = $o.webMode; webSrc = $o.webSrc; apiCode = $o.apiCode; phone = $o.phone; phoneCode = $o.phoneCode; syncRules = $o.syncRules; compose = [bool]$o.compose } | ConvertTo-Json -Depth 3
    [IO.File]::WriteAllText($sync.StatePath, $json)
  }

  # What earlier launches left running — the state file is shared by every
  # launch (and by -Stop), so it is the truth rather than this process's memory.
  function Read-StackState {
    $o = @{ pin = $null; api = $null; web = $null; phone = $null; webMode = $null; webSrc = $null; apiCode = $null; phoneCode = $null; syncRules = $null; compose = $false }
    try {
      $j = [IO.File]::ReadAllText($sync.StatePath) | ConvertFrom-Json -AsHashtable
      foreach ($k in 'pin', 'api', 'web', 'phone') {
        if ($j[$k] -and $j[$k].Pid) { $o[$k] = @{ Pid = [int]$j[$k].Pid; Start = [int64]$j[$k].Start } }
      }
      # what the running servers were started from, so new code restarts them
      foreach ($k in 'webMode', 'webSrc', 'apiCode', 'phoneCode', 'syncRules') { if ($j[$k]) { $o[$k] = [string]$j[$k] } }
      $o.compose = [bool]$j['compose']
    } catch { }
    $o
  }

  function Step-Files {
    Set-Row files busy 'checking…'
    $repo = $sync.Repo
    if (-not (Get-Command node.exe -ErrorAction SilentlyContinue)) { Stop-Step files 'Node.js is not on PATH.' }
    # Only what RUNNING the stack reads. Tests and docs are not needed, and
    # fetching them is the likeliest way to wedge a struggling OneDrive.
    $paths = @()
    if (Get-Command git.exe -ErrorAction SilentlyContinue) {
      $paths = @(& git.exe -C $repo ls-files 2>$null | Where-Object { $_ -notmatch '(^|/)(test|tests|e2e|__tests__)/|\.(test|spec)\.|^docs/|\.md$' })
    }
    $paths += '.env', 'apps/web/.env.local'
    $onlineOnly = 0x400000 -bor 0x1000   # RECALL_ON_DATA_ACCESS | OFFLINE: an online-only OneDrive file
    $fetch = @(foreach ($rel in $paths) {
        $full = Join-Path $repo $rel
        try { if ([int][IO.File]::GetAttributes($full) -band $onlineOnly) { $full } } catch { }
      })
    if ($fetch.Count) {
      Set-Row files busy "fetching $($fetch.Count) files from OneDrive…"
      foreach ($f in $fetch) {
        Assert-Running
        try { $null = [IO.File]::ReadAllBytes($f) }
        catch { Stop-Step files ("OneDrive isn't handing over the project files (stuck on {0}). Make sure OneDrive is running, then try again." -f [IO.Path]::GetFileName($f)) }
      }
    }
    foreach ($rel in 'docker-compose.yml', 'apps/server/package.json', 'apps/web/package.json', 'packages/db/package.json') {
      if (-not (Test-Path -LiteralPath (Join-Path $repo $rel))) { Stop-Step files "$rel is missing." }
    }
    # the build tree installs its own (Step-Code); this checkout's matter only when served
    if (-not $sync.Integrate) {
      foreach ($rel in $sync.ServerBins) {
        if (-not (Test-Path -LiteralPath (Join-Path $sync.Checkout $rel))) {
          Stop-Step files 'Dependencies are not installed. Run "pnpm install" once while online.'
        }
      }
    }
    $ready = $fetch.Count ? "ready (fetched $($fetch.Count) from OneDrive)" : 'ready'
    # what the Update button just did, said once
    if ($sync.UpdateNote) { $ready += " · $($sync.UpdateNote)"; $sync.UpdateNote = $null }
    Set-Row files ok $ready
  }

  # ── code: what the site is built from ─────────────────────────────────────
  # Unless -CheckoutOnly or -Dev, the servers run from a tree of their own beside
  # the repo: origin/main with every active local branch merged on top. A commit
  # on any branch, in any worktree, then reaches the site without its PR being
  # merged first, and no checkout anyone works in is touched.

  # Which commits the site should show, and a key that changes whenever any of
  # them does. Read-only and quick (two git calls): the watcher runs it every
  # few seconds. Active = has work origin/main doesn't, and a commit in the last
  # $ActiveDays days. wip/* branches are snapshots, not work to show, and neither
  # is a branch whose PR was closed (or squash-merged) at its current tip.

  # Tips of closed and merged PRs on GitHub (sha → PR number), looked up at most
  # once a minute: the watcher asks every few seconds and gh takes ~2 s. If gh
  # can't answer (offline, not signed in) the last answer stands, and with none
  # yet nothing is left out. A new commit on a closed branch brings it back.
  # The same answer gives the OPEN PRs by branch name, for the window to name.
  function Get-ClosedTips {
    if ($sync.ClosedTips -and [datetime]::UtcNow -lt $sync.ClosedNext) { return $sync.ClosedTips }
    $sync.ClosedNext = [datetime]::UtcNow.AddSeconds(60)
    $tips = $null
    $open = $null
    try {
      $psi = [Diagnostics.ProcessStartInfo]::new('gh.exe', 'pr list --state all --limit 300 --json number,headRefOid,headRefName,state')
      $psi.WorkingDirectory = $sync.Repo
      $psi.UseShellExecute = $false
      $psi.CreateNoWindow = $true
      $psi.RedirectStandardOutput = $true
      $psi.RedirectStandardError = $true
      $p = [Diagnostics.Process]::Start($psi)
      $out = $p.StandardOutput.ReadToEndAsync()
      $null = $p.StandardError.ReadToEndAsync()
      if (-not $p.WaitForExit(20000)) { try { $p.Kill() } catch {} }
      elseif ($p.ExitCode -eq 0) {
        $tips = @{}
        $open = @{}
        foreach ($pr in @($out.Result | ConvertFrom-Json)) {
          if ($pr.state -eq 'OPEN') { $open[$pr.headRefName] = $pr.number }
          else { $tips[$pr.headRefOid] = $pr.number }
        }
      }
    } catch {}
    if ($null -ne $open) { $sync.OpenPrs = $open }
    if ($null -ne $tips) { $sync.ClosedTips = $tips }
    elseif (-not $sync.ClosedWarned) { $sync.ClosedWarned = $true; Write-StackLog 'code     gh pr list failed: closed branches are not left out' }
    $sync.ClosedTips ?? @{}
  }

  function Get-CodeSelection {
    $repo = $sync.Repo
    $baseName = 'origin/main'
    $base = & git.exe -C $repo rev-parse --verify --quiet refs/remotes/origin/main 2>$null
    if (-not $base) { $baseName = 'main'; $base = & git.exe -C $repo rev-parse --verify --quiet refs/heads/main 2>$null }
    if (-not $base) { return $null }
    $cut = [DateTimeOffset]::UtcNow.AddDays(-$sync.ActiveDays).ToUnixTimeSeconds()
    $closed = Get-ClosedTips
    # newest first: when two branches conflict, the one committed to last wins
    $branches = @(& git.exe -C $repo for-each-ref "--no-merged=$base" --sort=-committerdate '--format=%(committerdate:unix) %(refname:short) %(objectname)' refs/heads 2>$null |
        ForEach-Object {
          $when, $name, $sha = $_ -split ' '
          if ([int64]$when -ge $cut -and $name -notmatch '^wip/' -and -not $closed.ContainsKey($sha)) { @{ Name = $name; Sha = $sha } }
        })
    $key = (@("$baseName=$base") + @($branches | ForEach-Object { "$($_.Name)=$($_.Sha)" })) -join ';'
    @{ Base = $base; BaseName = $baseName; Branches = $branches; Key = $key }
  }

  # What the site is built from, for the window and the shortcut's hover text:
  # the newest PR main has taken in (squash "… (#N)" or "Merge pull request #N"
  # on its first-parent line) and the newest commit anywhere in the build.
  # Tips are @{ Name; Sha }, main's own first. Never stops a start: an answer
  # git can't give is just left blank.
  function Get-BuildInfo([string]$Base, [object[]]$Tips, [string]$Dir = $sync.Repo) {
    $info = @{ Pr = $null; PrAt = $null; OpenPrs = @(); CommitAt = $null; CommitSha = ''; CommitFrom = '' }
    try {
      foreach ($line in @(& git.exe -C $Dir log --first-parent -300 '--format=%ct %s' $Base 2>$null)) {
        if ($line -match '^(\d+) (?:.*\(#(\d+)\)\s*$|Merge pull request #(\d+))') {
          $info.Pr = [int]($Matches[2] ?? $Matches[3])
          $info.PrAt = [DateTimeOffset]::FromUnixTimeSeconds([int64]$Matches[1]).LocalDateTime
          break
        }
      }
      $Tips = @($Tips | Where-Object { $_ -and $_.Sha })
      if ($Tips.Count) {
        $dates = @(& git.exe -C $Dir show -s '--format=%ct %h' @($Tips | ForEach-Object { $_.Sha }) 2>$null)
        $best = -1
        for ($i = 0; $i -lt [math]::Min($dates.Count, $Tips.Count); $i++) {
          $when, $short = $dates[$i] -split ' '
          if ([int64]$when -gt $best) {
            $best = [int64]$when
            $info.CommitAt = [DateTimeOffset]::FromUnixTimeSeconds($best).LocalDateTime
            $info.CommitSha = $short
            $info.CommitFrom = $Tips[$i].Name
          }
        }
      }
      $open = $sync.OpenPrs ?? @{}
      $info.OpenPrs = @($Tips | ForEach-Object { $open[$_.Name] } | Where-Object { $_ } | Sort-Object -Unique)
    } catch { Write-StackLog "code     build info: $($_.Exception.Message)" }
    $info
  }

  # git in the build tree, as a merge bot: its own name on the merge commits
  # (they never leave the tree) and none of the repo's hooks.
  function Invoke-TreeGit {
    $ErrorActionPreference = 'Continue'
    $out = & git.exe -C $sync.TreeDir -c 'user.name=Prisms preview' -c 'user.email=preview@prisms.invalid' -c "core.hooksPath=$($sync.NoHooksDir)" @args 2>&1 | Out-String
    @{ Code = $LASTEXITCODE; Out = $out.Trim() }
  }

  # What the API runs, so a running one is started over once its code changed.
  function Get-ApiCode {
    $ids = & git.exe -C $sync.Src rev-parse HEAD:apps/server HEAD:packages/db HEAD:packages/core HEAD:pnpm-lock.yaml 2>$null
    "$($sync.Src)|$($ids -join ',')"
  }

  # The pnpm store that already holds this repo's packages. Installs here run
  # inside Claude sessions, and Claude Desktop is a packaged app: its pnpm store
  # lands in a private copy of AppData (Packages\<app>\LocalCache\Local\pnpm),
  # while a launch from the desktop sees the real AppData, where the store has
  # next to nothing. The fullest store wins, so the tree installs by linking,
  # offline, and keeps sharing what later installs add.
  function Get-PnpmStore {
    $local = [Environment]::GetFolderPath('LocalApplicationData')
    $candidates = @(Join-Path $local 'pnpm\store')
    $candidates += @(Get-ChildItem -LiteralPath (Join-Path $local 'Packages') -Directory -ErrorAction SilentlyContinue |
        ForEach-Object { Join-Path $_.FullName 'LocalCache\Local\pnpm\store' })
    $best = $null
    $size = -1
    foreach ($c in $candidates) {
      $db = Get-ChildItem -LiteralPath $c -Filter 'index.db' -Recurse -Depth 1 -File -ErrorAction SilentlyContinue | Select-Object -First 1
      if ($db -and $db.Length -gt $size) { $best = $c; $size = $db.Length }
    }
    $best
  }

  function Step-Code {
    if (-not $sync.Integrate) {
      $sync.Src = $sync.Checkout
      # a worktree has no .env of its own; one it does have is left as it is
      foreach ($rel in '.env', 'apps\web\.env.local') {
        $from = Join-Path $sync.Repo $rel
        $to = Join-Path $sync.Src $rel
        if ((Test-Path -LiteralPath $from) -and -not (Test-Path -LiteralPath $to)) { Copy-Item -LiteralPath $from -Destination $to }
      }
      $sync.CodeNote = ''
      $headSha = & git.exe -C $sync.Checkout rev-parse HEAD 2>$null
      $headName = & git.exe -C $sync.Checkout rev-parse --abbrev-ref HEAD 2>$null
      $sync.BuildInfo = Get-BuildInfo 'HEAD' @(@{ Name = $headName; Sha = $headSha }) $sync.Checkout
      Set-Row code ok ($sync.WebMode -eq 'dev' ? 'this checkout, live (dev server)' : 'this checkout as it is')
      return
    }
    Set-Row code busy 'looking for commits…'
    $sel = Get-CodeSelection
    if (-not $sel) { Stop-Step code "This repository has no main branch to build on." }
    # what this start is building; the watcher compares against it
    $sync.CodeKey = $sel.Key
    $tree = $sync.TreeDir
    if (-not (Test-Path -LiteralPath (Join-Path $tree '.git'))) {
      Set-Row code busy 'setting up the build tree…'
      # a leftover folder that is no longer a worktree; rmdir won't follow pnpm's links out of it
      if (Test-Path -LiteralPath $tree) { $null = Invoke-Logged ('rmdir /s /q "' + $tree + '"') 300 }
      $null = Invoke-Logged ('git.exe -C "' + $sync.Repo + '" worktree prune') 60 -Quiet
      $r = Invoke-Logged ('git.exe -C "' + $sync.Repo + '" worktree add --detach "' + $tree + '" ' + $sel.Base) 300
      if ($r.Code -ne 0) { Stop-Step code "Couldn't set up the build tree: $(Get-LastLine $r.Out)" }
    }

    # Merged already, for exactly these commits? Then the tree is reused as it is.
    $last = $null
    try { $last = [IO.File]::ReadAllText($sync.CodePath) | ConvertFrom-Json -AsHashtable } catch { }
    $head = (Invoke-TreeGit rev-parse HEAD).Out
    $clean = -not (Invoke-TreeGit status --porcelain --untracked-files=no).Out
    if ($last -and $last.Key -eq $sel.Key -and $last.Head -eq $head -and $clean) {
      $merged = @($last.Merged | Where-Object { $_ })
      $skipped = @($last.Skipped | Where-Object { $_ })
    } else {
      $n = $sel.Branches.Count
      Set-Row code busy "merging $n branch$($n -eq 1 ? '' : 'es') onto $($sel.BaseName)…"
      # a merge cut off halfway (a cancelled start) is thrown away with the rest
      $null = Invoke-TreeGit merge --abort
      $r = Invoke-TreeGit checkout -q --detach --force $sel.Base
      if ($r.Code -ne 0) { Stop-Step code "Couldn't reset the build tree: $(Get-LastLine $r.Out)" }
      # untracked files only: node_modules, dist and .env are ignored, so they stay
      $null = Invoke-TreeGit clean -fdq
      $merged = @()
      $skipped = @()
      foreach ($b in $sel.Branches) {
        Assert-Running
        $r = Invoke-TreeGit merge --no-ff --no-edit -m "preview: $($b.Name)" $b.Sha
        if ($r.Code -eq 0) { $merged += $b.Name; continue }
        # Conflicts only in what the site never runs (tests, docs)? Then the tree
        # keeps its side of those files and the branch goes in anyway.
        $conflicts = @((Invoke-TreeGit diff --name-only --diff-filter=U).Out -split "`r?`n" | Where-Object { $_ })
        if ($conflicts.Count -and -not @($conflicts | Where-Object { $_ -notmatch $sync.InertPaths }).Count) {
          foreach ($p in $conflicts) {
            # its side, or gone when the tree deleted it
            if ((Invoke-TreeGit checkout --ours -- $p).Code -ne 0) { $null = Invoke-TreeGit rm -q -- $p }
            $null = Invoke-TreeGit add -- $p
          }
          if ((Invoke-TreeGit commit --no-edit -q).Code -eq 0) {
            $merged += $b.Name
            Write-StackLog "code     $($b.Name): kept the tree's side of $($conflicts -join ', ') (not served)"
            continue
          }
        }
        # a branch that conflicts with main or a newer branch is left out, whole
        $null = Invoke-TreeGit merge --abort
        $skipped += $b.Name
        Write-StackLog "code     left out $($b.Name): $(Get-LastLine $r.Out)"
      }
      $head = (Invoke-TreeGit rev-parse HEAD).Out
      [IO.File]::WriteAllText($sync.CodePath, (@{ Key = $sel.Key; Head = $head; Merged = $merged; Skipped = $skipped } | ConvertTo-Json))
      Write-StackLog ('code     {0} ({1}) + [{2}]{3}' -f $sel.BaseName, $sel.Base.Substring(0, 7), ($merged -join ', '),
          ($skipped.Count ? " · left out [$($skipped -join ', ')]" : ''))
    }

    # The gitignored settings the servers read (the port overrides above all:
    # without them the database URL falls back to :5432, another Postgres here).
    foreach ($rel in '.env', 'apps\web\.env.local') {
      $from = Join-Path $sync.Repo $rel
      if (Test-Path -LiteralPath $from) { Copy-Item -LiteralPath $from -Destination (Join-Path $tree $rel) -Force }
    }

    # Its own packages: workspace links are relative, so this checkout's
    # node_modules can't be borrowed. Installed again only when a manifest or the
    # lockfile changed; the store is shared, so that is mostly linking.
    $manifests = @((Invoke-TreeGit ls-tree -r HEAD).Out -split "`r?`n" |
        Where-Object { $_ -match '\t(pnpm-lock\.yaml|pnpm-workspace\.yaml|(.+/)?package\.json)$' })
    $want = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($manifests -join "`n")))
    $stamp = Join-Path $tree 'node_modules\.prisms-install'
    $have = ''
    try { $have = [IO.File]::ReadAllText($stamp).Trim() } catch { }
    $missing = @($sync.ServerBins | Where-Object { -not (Test-Path -LiteralPath (Join-Path $tree $_)) })
    if ($have -ne $want -or $missing.Count) {
      Set-Row code busy 'installing packages (the first time takes a few minutes)…'
      $pm = 'pnpm'
      try { $pm = ([IO.File]::ReadAllText((Join-Path $tree 'package.json')) | ConvertFrom-Json).packageManager } catch { }
      # What the stack runs, not the mobile app. CI=true: no one to answer pnpm's
      # questions. minimum-release-age=0 (approved by the repo owner, 2026-11-19):
      # pnpm 11 otherwise re-checks every entry of a FROZEN lockfile against its
      # one-day release-age policy, downloading the full registry metadata of all
      # ~1600 packages first (tens of MB apiece for some). From a desktop launch,
      # with nothing cached, that ran past ten minutes and failed. The policy
      # already applied when each branch resolved its dependencies; this install
      # only links what the lockfile says.
      # (Set through the environment: pnpm 11 takes settings as pnpm_config_*,
      # and ignores a --config.minimum-release-age flag.)
      $pnpmEnv = @{ CI = 'true'; pnpm_config_minimum_release_age = '0' }
      $store = Get-PnpmStore
      if ($store) { $pnpmEnv.pnpm_config_store_dir = $store; Write-StackLog "code     pnpm store $store" }
      $r = Invoke-Logged "npx.cmd --yes $pm install --frozen-lockfile --prefer-offline --filter @prisms/web... --filter @prisms/server... --filter @prisms/db..." 1800 $pnpmEnv $tree
      if ($r.Code -ne 0) { Stop-Step code "Installing the build tree's packages failed: $(Get-FailureText $r.Out)" }
      try { [IO.File]::WriteAllText($stamp, $want) } catch { }
    }

    $sync.Src = $tree
    $nl = [Environment]::NewLine
    $note = "Built from $($sel.BaseName) ($($sel.Base.Substring(0, 7)))"
    if ($merged.Count) { $note += "${nl}with: $($merged -join ', ')" }
    if ($skipped.Count) { $note += "${nl}left out (they conflict): $($skipped -join ', ')" }
    $sync.CodeNote = $note
    $tips = @(@{ Name = 'main'; Sha = $sel.Base }) + @($sel.Branches | Where-Object { $merged -contains $_.Name })
    $sync.BuildInfo = Get-BuildInfo $sel.Base $tips
    $detail = "main + $($merged.Count) branch$($merged.Count -eq 1 ? '' : 'es')"
    if ($skipped.Count) {
      $detail += " · left out: $($skipped -join ', ')"
      Set-Row code warn $detail
    } else {
      Set-Row code ok $detail
    }
  }

  # Can WSL boot the distro and run a command in it? After the PC wakes from
  # standby its VM can be left wedged: every `wsl` call then hangs until Windows
  # gives up with HCS_E_CONNECTION_TIMEOUT. Nothing downstream can tell that
  # from "Docker isn't up yet", so it is asked directly.
  function Test-WslResponds([int]$TimeoutSec) {
    $r = Invoke-Logged (Get-WslCommand 'true') $TimeoutSec -Quiet
    $r.Code -eq 0
  }

  # A wedged VM only comes back by being shut down. That ends every distro, but
  # a WSL that doesn't answer isn't running anyone's work. It is done at most
  # once per start, and BEFORE the pin below, which a shutdown would kill.
  function Confirm-WslResponds {
    if (Test-WslResponds 60) { return }
    Set-Row wsl busy "WSL isn't answering (it can hang after the PC sleeps), restarting it…"
    $null = Invoke-Logged 'wsl.exe --shutdown' 120
    if (Test-WslResponds 90) { return }
    Stop-Step wsl "WSL won't start, even after being restarted. Restart the PC (or run `"wsl --shutdown`" in a terminal), then try again."
  }

  function Step-Docker {
    $d = $sync.Distro
    Set-Row wsl busy "starting $d…"
    if (-not (Get-Command wsl.exe -ErrorAction SilentlyContinue)) { Stop-Step wsl 'WSL is not installed.' }
    # Asked FIRST and with a time limit: this call is what hangs on a wedged
    # WSL. An answer that never comes reads as "not running", i.e. as a cold boot.
    $listing = Invoke-Logged 'wsl.exe -l --running -q' 60 -Quiet
    $running = @(($listing.Code -eq 0 ? $listing.Out : '') -split "`r?`n" | ForEach-Object { $_.Trim() } | Where-Object { $_ })
    $sync.WslWasRunning = $running -contains $d
    Confirm-WslResponds
    if (-not (Test-Alive $sync.Owned.pin)) {
      # Something long-lived inside the distro is what stops WSL (and Docker
      # with it) idling out from under the stack.
      $psi = [Diagnostics.ProcessStartInfo]::new('wsl.exe', "-d $d -e sleep infinity")
      $psi.UseShellExecute = $false
      $psi.CreateNoWindow = $true
      $sync.Owned.pin = Get-ProcessRecord ([Diagnostics.Process]::Start($psi))
      Save-StackState
    }
    Set-Row wsl busy 'waiting for Docker…'
    $script:dockerVersion = ''
    $ready = Wait-Until {
      $r = Invoke-Logged (Get-WslCommand 'docker info --format {{.ServerVersion}}') 30 -Quiet
      if ($r.Code -eq 0) { $script:dockerVersion = Get-LastLine $r.Out; $true } else { $false }
    } 120 2000
    if (-not $ready) { Stop-Step wsl "Docker isn't answering inside WSL ($d). The launcher log has its last words." }
    Set-Row wsl ok "Docker $script:dockerVersion"
  }

  function Get-Health([string]$Service) {
    (Invoke-Logged (Get-WslCommand "docker inspect -f {{.State.Health.Status}} prisms-$Service-1") 30 -Quiet).Out.Trim()
  }

  function Step-Database {
    Set-Row db busy 'starting…'
    $ps = Invoke-Logged (Get-WslCommand 'docker compose ps --status running --services') 60
    $sync.RunningBefore = @($ps.Out -split "`r?`n" | ForEach-Object { $_.Trim() } | Where-Object { $_ -match '^[\w.-]+$' })
    # The containers are this launcher's to stop if it found none running — or
    # found them only because booting WSL brought them back on its own
    # (`restart: unless-stopped`). Once claimed, a claim sticks until a stop.
    if (-not $sync.WslWasRunning -or -not $sync.RunningBefore.Count) { $sync.Owned.compose = $true; Save-StackState }
    $r = Invoke-Logged (Get-WslCommand 'docker compose up -d postgres') 180
    if ($r.Code -ne 0) { Stop-Step db "Docker couldn't start Postgres: $(Get-LastLine $r.Out)" }
    $ready = Wait-Until { (Test-Port $sync.DbPort) -and (Get-Health 'postgres') -eq 'healthy' } 120 1500
    if (-not $ready) { Stop-NoAnswer db $sync.DbPort "Postgres didn't become ready on :$($sync.DbPort)." }
    Set-Row db ok "up on :$($sync.DbPort)"
  }

  function Get-MigrationCount {
    $r = Invoke-Logged (Get-WslCommand 'docker compose exec -T postgres psql -U prisms -d prisms -tAc "select count(*) from drizzle.drizzle_migrations"') 30 -Quiet
    $n = 0
    # -1: no migrations table yet, i.e. a fresh database
    ($r.Code -eq 0 -and [int]::TryParse((Get-LastLine $r.Out), [ref]$n)) ? $n : -1
  }

  function Step-Migrate {
    Set-Row migrate busy 'applying…'
    $before = Get-MigrationCount
    $run = Get-PackageScript migrate 'packages\db' 'db:migrate'
    $r = Invoke-Logged $run.Command 240 @{ PATH = $run.Path; PRISMS_DB_TEST_URL = $null } $run.Dir
    if ($r.Code -ne 0) { Stop-Step migrate "Migrations failed: $(Get-LastLine $r.Out)" }
    $new = (Get-MigrationCount) - [math]::Max($before, 0)
    $sync.SchemaChanged = $new -gt 0
    Set-Row migrate ok ($new -gt 0 ? "applied $new new" : 'up to date')
  }

  # PowerSync reads its sync streams once, when it boots, from the
  # packages/db/sync-streams.yaml compose mounts (this checkout's, $sync.Repo).
  # A column added there (user_settings.reserved_hours) reaches no client until
  # the service boots again: settings saved fine, then snapped back to the
  # default on the next sync. So the file's content is remembered, and a change
  # recreates the container (recreated, not restarted: a single-file bind mount
  # can keep the file it was made with).
  function Get-SyncRulesHash {
    $f = Join-Path $sync.Repo 'packages\db\sync-streams.yaml'
    if (-not (Test-Path -LiteralPath $f)) { return $null }
    (Get-FileHash -LiteralPath $f -Algorithm SHA256).Hash
  }

  function Step-Sync {
    Set-Row sync busy 'starting…'
    $wasUp = $sync.RunningBefore -contains 'powersync'
    $r = Invoke-Logged (Get-WslCommand 'docker compose up -d powersync') 180
    if ($r.Code -ne 0) { Stop-Step sync "Docker couldn't start PowerSync: $(Get-LastLine $r.Out)" }
    $rules = Get-SyncRulesHash
    # none remembered yet (a stack from before this check) counts as changed: one recreate, then known
    $rulesChanged = $wasUp -and $rules -and $sync.Owned.syncRules -ne $rules
    if ($rulesChanged) {
      Set-Row sync busy 'restarting for the new sync streams…'
      $null = Invoke-Logged (Get-WslCommand 'docker compose up -d --force-recreate powersync') 180
    } elseif ($wasUp -and $sync.SchemaChanged) {
      Set-Row sync busy 'restarting for the new schema…'
      $null = Invoke-Logged (Get-WslCommand 'docker compose restart powersync') 120
    }
    if ($rules -and $sync.Owned.syncRules -ne $rules) {
      $sync.Owned.syncRules = $rules
      Save-StackState
    }
    $probe = "http://127.0.0.1:$($sync.SyncPort)/probes/liveness"
    if (-not (Wait-Until { (Get-HttpStatus $probe 3) -eq 200 } 150 1500)) { Stop-NoAnswer sync $sync.SyncPort "PowerSync didn't come up on :$($sync.SyncPort)." }
    Set-Row sync ok "up on :$($sync.SyncPort)"
  }

  # Answering is not enough: it has to be PRISMS answering. Compose's api stub
  # also serves /health (on :3001, wherever .env does not move it), so the API
  # must name itself; the web app must serve the Prisms page.
  function Test-ServerReady([string]$Key) {
    try {
      if ($Key -eq 'api') {
        $r = Invoke-RestMethod -Uri "http://127.0.0.1:$($sync.ApiPort)/health" -TimeoutSec 10 -NoProxy -ErrorAction Stop
        return $r.service -eq 'prisms-api'
      }
      # the dev server's first page load can take a while: Vite transforms on demand
      $r = Invoke-WebRequest -Uri "http://localhost:$($sync.WebPort)/" -TimeoutSec 60 -NoProxy -ErrorAction Stop
      return [bool]($r.Content -match '<title>Prisms</title>')
    } catch { return $false }
  }

  # A hash of everything the web bundle is made from. The CONTENT, not the
  # timestamps: switching branches and back rewrites every file's time and none
  # of its bytes, and should not cost a rebuild.
  function Get-WebBuildFingerprint {
    $repo = $sync.Src
    $files = [Collections.Generic.List[string]]::new()
    foreach ($dir in 'apps\web\src', 'apps\web\public', 'packages\ui\src', 'packages\core\src') {
      $full = Join-Path $repo $dir
      if (Test-Path -LiteralPath $full) { $files.AddRange([IO.Directory]::GetFiles($full, '*', [IO.SearchOption]::AllDirectories)) }
    }
    # `.env*` in apps\web is where Vite reads build-time settings from
    $single = @('apps\web\index.html', 'apps\web\vite.config.ts', 'apps\web\package.json', 'apps\web\tsconfig.json',
      'apps\web\.env', 'apps\web\.env.local', 'apps\web\.env.production', 'apps\web\.env.production.local',
      'packages\ui\package.json', 'packages\core\package.json', 'pnpm-lock.yaml')
    foreach ($rel in $single) {
      $full = Join-Path $repo $rel
      if (Test-Path -LiteralPath $full) { $files.Add($full) }
    }
    $files.Sort([StringComparer]::Ordinal)
    $utf8 = [Text.Encoding]::UTF8
    $hash = [Security.Cryptography.IncrementalHash]::CreateHash([Security.Cryptography.HashAlgorithmName]::SHA256)
    try {
      # the PowerSync URL is compiled into the bundle, so it is part of what was built
      $hash.AppendData($utf8.GetBytes("VITE_POWERSYNC_URL=$($sync.SyncUrl)`n"))
      foreach ($f in $files) {
        $hash.AppendData($utf8.GetBytes($f.Substring($repo.Length) + "`n"))
        $hash.AppendData([IO.File]::ReadAllBytes($f))
      }
      [Convert]::ToHexString($hash.GetHashAndReset())
    } finally { $hash.Dispose() }
  }

  # Build the bundle unless dist already holds one made from exactly what is on
  # disk now. The fingerprint is kept INSIDE dist: any other build empties that
  # folder and takes the stamp with it, so a bundle this launcher did not make
  # (other settings, another branch) is never mistaken for a current one.
  # Returns whether it built — a server already serving dist then starts over.
  function Update-WebBuild {
    $dist = Join-Path $sync.Src 'apps\web\dist'
    $stamp = Join-Path $dist '.prisms-build'
    $want = ''
    try { $want = Get-WebBuildFingerprint }
    catch {
      if ($_.Exception.Message -match 'cloud file provider|cloud operation') {
        Stop-Step web "OneDrive isn't handing over the web app's files. Make sure OneDrive is running, then try again."
      }
      Stop-Step web "Couldn't read the web app's files: $($_.Exception.Message)"
    }
    $have = ''
    try { $have = [IO.File]::ReadAllText($stamp).Trim() } catch { }
    if ($have -eq $want -and (Test-Path -LiteralPath (Join-Path $dist 'index.html'))) { return $false }
    Set-Row web busy 'building…'
    $run = Get-PackageScript web 'apps\web' 'build'
    $clock = [Diagnostics.Stopwatch]::StartNew()
    # -Quiet: a good build's chunk listing is not news; a failed one is logged whole
    $r = Invoke-Logged $run.Command 600 @{ PATH = $run.Path; VITE_POWERSYNC_URL = $sync.SyncUrl } $run.Dir -Quiet
    if ($r.Code -ne 0) { Stop-Step web "The web app didn't build: $(Get-FailureText $r.Out)" }
    [IO.File]::WriteAllText($stamp, $want)
    Write-StackLog ('web      built in {0:n0} s' -f $clock.Elapsed.TotalSeconds)
    $true
  }

  # The API and the web app: both are host processes this launcher owns only
  # if it started them.
  function Step-Server([string]$Key) {
    $isApi = $Key -eq 'api'
    $name = $isApi ? 'The API server' : 'The web app'
    $port = $isApi ? $sync.ApiPort : $sync.WebPort
    $up = (-not $isApi -and $sync.WebMode -eq 'dev') ? "up on :$port (dev server)" : "up on :$port"
    $mine = Test-Alive $sync.Owned[$Key]
    # An API of ours started from other code (new commits, or another tree) is
    # started over; one that someone else runs is still theirs to keep.
    if ($isApi -and $mine -and $sync.Owned.apiCode -ne (Get-ApiCode)) {
      Set-Row $Key busy 'restarting for the new code…'
      Stop-Tree $sync.Owned[$Key].Pid
      [void](Wait-Until { -not (Test-Port $port) } 20 300)
      $mine = $false
    }
    # The web app: unless someone else's server holds the port (theirs to keep,
    # whatever it serves), make the bundle current first, then start a server of
    # ours over if it is the wrong kind, serves another tree, or was serving the
    # bundle just replaced.
    if (-not $isApi -and ($mine -or -not (Test-Port $port))) {
      $built = $sync.WebMode -eq 'build' -and (Update-WebBuild)
      if ($mine -and ($built -or $sync.Owned.webMode -ne $sync.WebMode -or $sync.Owned.webSrc -ne $sync.Src)) {
        Set-Row $Key busy 'restarting…'
        Stop-Tree $sync.Owned[$Key].Pid
        [void](Wait-Until { -not (Test-Port $port) } 20 300)
        $mine = $false
      }
    }
    if (Test-Port $port) {
      Set-Row $Key busy 'checking…'
      if (Test-ServerReady $Key) { Set-Row $Key ok ($mine ? $up : "already running on :$port"); return }
      Stop-Step $Key "Port $port is taken by $(Get-PortOwner $port), which isn't Prisms."
    }
    if ($mine) { Stop-Tree $sync.Owned[$Key].Pid }   # ours, but no longer listening: start it over
    Set-Row $Key busy 'starting…'
    if ($isApi) {
      $run = Get-PackageScript api 'apps\server' 'start'
      $environment = @{
        PATH                        = $run.Path
        # The dev stack's PowerSync key. The gitignored .env carries
        # prod-derived values this PowerSync rejects, and shell env beats .env.
        POWERSYNC_JWT_SECRET        = 'prisms-dev-secret-change-me-32by'
        POWERSYNC_JWT_KID           = 'powersync-dev'
        POWERSYNC_JWT_AUDIENCE      = 'powersync-dev'
        PS_JWT_K_B64URL             = 'cHJpc21zLWRldi1zZWNyZXQtY2hhbmdlLW1lLTMyYnk'
        PORT                        = "$port"
        BETTER_AUTH_URL             = $sync.Url
        BETTER_AUTH_TRUSTED_ORIGINS = $sync.Url
        PRISMS_JOBS_ENABLED         = 'true'
        # The phone gateway says which phone is calling (X-Real-IP), so sign-in
        # attempts are counted per phone. Believed from this computer only: the
        # API's own port is open to the network too.
        TRUST_PROXY                 = 'loopback'
      }
      $sync.Owned.apiCode = Get-ApiCode
    } else {
      # Exactly :5173. Auth trusts that origin, so a server that drifted to
      # :5174 would be a site nobody can sign in to. `preview` serves the bundle
      # Update-WebBuild made (above); `dev` is Vite's dev server.
      $run = Get-PackageScript web 'apps\web' ($sync.WebMode -eq 'dev' ? 'dev' : 'preview') "--port $port --strictPort"
      # the same PowerSync port compose publishes, so the two cannot disagree
      # (the dev server reads it now; the bundle had it compiled in)
      $environment = @{ PATH = $run.Path; VITE_POWERSYNC_URL = $sync.SyncUrl }
      $sync.Owned.webMode = $sync.WebMode
      $sync.Owned.webSrc = $sync.Src
    }
    $log = Join-Path $sync.LogDir "$Key.log"
    $proc = Start-Hidden $run.Command $log $environment $run.Dir
    $sync.Owned[$Key] = Get-ProcessRecord $proc
    Save-StackState
    $ready = Wait-Until { $proc.HasExited -or ((Test-Port $port) -and (Test-ServerReady $Key)) } 180 1000
    if ($proc.HasExited -or -not $ready) {
      if (-not $proc.HasExited) { Stop-Tree $proc.Id }
      $sync.Owned[$Key] = $null
      Save-StackState
      Stop-Step $Key "$name didn't start: $(Get-FailureReason $log)"
    }
    Set-Row $Key ok $up
  }

  # The gateway the phone app talks to (scripts/phone-gateway.mjs): the API and
  # PowerSync under one address that a phone on the same Wi-Fi can use.
  function Get-PhoneCode {
    $files = @('scripts\phone-gateway.mjs', 'scripts\phone-mdns.mjs', 'scripts\phone-tls.mjs', 'packages\ui\src\model\qr.ts' | ForEach-Object { Join-Path $sync.Src $_ } | Where-Object { Test-Path -LiteralPath $_ })
    if (-not $files -or $files[0] -notlike '*phone-gateway.mjs') { return $null }
    @(Get-FileHash -LiteralPath $files -Algorithm SHA256).Hash -join ','
  }

  function Test-PhoneReady {
    try { (Invoke-RestMethod -Uri "http://127.0.0.1:$($sync.PhonePort)/phone/hello" -TimeoutSec 5 -NoProxy -ErrorAction Stop).app -eq 'prisms' } catch { $false }
  }

  # An extra: whatever goes wrong here is said on its row, never thrown.
  function Step-Phone {
    try {
      $port = $sync.PhonePort
      $code = Get-PhoneCode
      if (-not $code) { Set-Row phone off 'not in this build'; return }
      $mine = Test-Alive $sync.Owned.phone
      if ($mine -and ($sync.Owned.phoneCode -ne $code -or -not (Test-Port $port))) {
        Set-Row phone busy 'restarting…'
        Stop-Tree $sync.Owned.phone.Pid
        [void](Wait-Until { -not (Test-Port $port) } 10 200)
      }
      if (Test-Port $port) {
        if (Test-PhoneReady) { Set-Row phone ok $sync.PhoneReady }
        else { Set-Row phone warn "port $port is taken by $(Get-PortOwner $port)" }
        return
      }
      Set-Row phone busy 'starting…'
      $log = Join-Path $sync.LogDir 'phone.log'
      $environment = @{ PRISMS_PHONE_PORT = "$port"; PRISMS_API_URL = "http://localhost:$($sync.ApiPort)"; PRISMS_SYNC_URL = $sync.SyncUrl; PRISMS_WEB_ORIGIN = $sync.Url }
      $proc = Start-Hidden 'node scripts\phone-gateway.mjs' $log $environment $sync.Src
      $sync.Owned.phone = Get-ProcessRecord $proc
      $sync.Owned.phoneCode = $code
      Save-StackState
      if ((Wait-Until { $proc.HasExited -or (Test-PhoneReady) } 20 300) -and -not $proc.HasExited) { Set-Row phone ok $sync.PhoneReady; return }
      if (-not $proc.HasExited) { Stop-Tree $proc.Id }
      $sync.Owned.phone = $null
      Save-StackState
      Set-Row phone warn "didn't start: $(Get-FailureReason $log)"
    } catch [OperationCanceledException] {
      throw
    } catch {
      Write-StackLog "phone: $($_ | Out-String)"
      Set-Row phone warn "didn't start: $($_.Exception.Message)"
    }
  }

  # ── update ────────────────────────────────────────────────────────────────
  # The window's Update button: bring the checkout to the newest main on
  # GitHub, reinstall packages if they changed, then start the stack as usual,
  # which rebuilds the web app and runs any new migrations. It only ever moves
  # FORWARD to origin/main. It never commits, stashes or merges, and it
  # declines (saying why) rather than touch work that isn't on main yet.

  function Invoke-Git([string]$GitArgs, [int]$TimeoutSec = 60) {
    # no credential prompt to hang on behind a hidden window
    Invoke-Logged ('git.exe -C "' + $sync.Repo + '" ' + $GitArgs) $TimeoutSec @{ GIT_TERMINAL_PROMPT = '0' }
  }

  function Get-GitLine([string]$GitArgs) { Get-LastLine (Invoke-Git $GitArgs).Out }

  # What an update would do, decided before anything is touched. Throws (as a
  # refusal) when it shouldn't happen at all.
  function Get-UpdatePlan {
    if (-not (Get-Command git.exe -ErrorAction SilentlyContinue)) { throw [InvalidOperationException]::new('Git is not on PATH.') }
    $dirty = @((Invoke-Git 'status --porcelain --untracked-files=no').Out -split "`r?`n" | Where-Object { $_ })
    if ($dirty.Count) {
      throw [InvalidOperationException]::new("There are uncommitted changes in $($dirty.Count) file$($dirty.Count -eq 1 ? '' : 's'). Commit or stash them, then update.")
    }
    $fetch = Invoke-Git 'fetch origin main' 180
    if ($fetch.Code -ne 0) { throw [InvalidOperationException]::new("Couldn't reach GitHub: $(Get-LastLine $fetch.Out)") }
    $branch = Get-GitLine 'rev-parse --abbrev-ref HEAD'
    $head = Get-GitLine 'rev-parse HEAD'
    $target = Get-GitLine 'rev-parse origin/main'
    if ($branch -ne 'main' -and (Invoke-Git "merge-base --is-ancestor HEAD origin/main").Code -ne 0) {
      throw [InvalidOperationException]::new("This checkout is on ""$branch"", which has work that isn't on main yet. Update leaves it alone: merge it first, or switch to main yourself.")
    }
    $hasMain = (Invoke-Git 'rev-parse --verify --quiet refs/heads/main').Code -eq 0
    if ($hasMain -and (Invoke-Git 'merge-base --is-ancestor refs/heads/main origin/main').Code -ne 0) {
      throw [InvalidOperationException]::new("The local main has commits that aren't on GitHub, so it can't simply move forward. Push them or sort it out yourself.")
    }
    @{ Branch = $branch; Head = $head; Target = $target; HasMain = $hasMain; Current = ($branch -eq 'main' -and $head -eq $target) }
  }

  # Move to main at origin/main. Returns the files that changed on disk.
  function Update-Checkout($Plan) {
    if ($Plan.Branch -ne 'main') {
      Set-Row files busy 'switching to main…'
      # Bring the main BRANCH up to date first, without checking it out. Switching
      # to a stale main would check out an old tree, and any untracked file that
      # old tree tracks (a leftover icon, say) makes git refuse and abort. The
      # plan already proved main is behind origin/main, so this only moves forward.
      # It can fail (main checked out in another worktree): then the switch below
      # still works for the usual case, and the fast-forward after it finishes.
      if ($Plan.HasMain) { [void](Invoke-Git 'fetch origin main:main') }
      $r = $Plan.HasMain ? (Invoke-Git 'switch main') : (Invoke-Git 'switch -c main --track origin/main')
      if ($r.Code -ne 0) { Stop-Step files "Couldn't switch to main: $(Get-LastLine $r.Out)" }
    }
    Set-Row files busy 'downloading the latest version…'
    $r = Invoke-Git 'merge --ff-only origin/main' 120
    if ($r.Code -ne 0) { Stop-Step files "Couldn't move main forward: $(Get-LastLine $r.Out)" }
    @((Invoke-Git "diff --name-only $($Plan.Head) HEAD").Out -split "`r?`n" | Where-Object { $_ })
  }

  # pnpm the way the repo pins it, through npx: a pnpm installed from inside a
  # packaged app is invisible to anything launched from the desktop. CI=true
  # answers pnpm's "remove node_modules?" question, which has no one to ask here.
  function Install-Packages {
    # minutes, not seconds: a desktop launch has its own package cache to fill
    Set-Row files busy 'installing packages (can take a few minutes)…'
    $pm = 'pnpm'
    try { $pm = ([IO.File]::ReadAllText((Join-Path $sync.Repo 'package.json')) | ConvertFrom-Json).packageManager } catch { }
    $r = Invoke-Logged "npx.cmd --yes $pm install --frozen-lockfile" 1800 @{ CI = 'true' }
    if ($r.Code -ne 0) { Stop-Step files "Installing packages failed: $(Get-FailureText $r.Out)" }
  }

  # The servers run out of node_modules and the built bundle, which the update
  # replaces underneath them: they go first. The containers stay up.
  function Stop-OwnedServers {
    $sync.Owned = Read-StackState
    foreach ($k in 'web', 'api') {
      if (Test-Alive $sync.Owned[$k]) {
        Set-Row $k busy 'stopping for the update…'
        Stop-Tree $sync.Owned[$k].Pid
        $port = $k -eq 'api' ? $sync.ApiPort : $sync.WebPort
        [void](Wait-Until { -not (Test-Port $port) } 20 300)
        Set-Row $k off 'stopped for the update'
      }
      $sync.Owned[$k] = $null
    }
    $sync.Owned.webMode = $null
    Save-StackState
  }

  # With the build tree, the site doesn't depend on what this checkout has
  # checked out, so Update only gets main from GitHub: the start that follows
  # merges every active branch onto it again. No checkout is touched (the local
  # main ref is moved forward only where git can do that without one).
  function Get-NewerMain {
    $before = Get-GitLine 'rev-parse --verify --quiet refs/remotes/origin/main'
    $fetch = Invoke-Git 'fetch origin main' 180
    if ($fetch.Code -ne 0) { throw [InvalidOperationException]::new("Couldn't reach GitHub: $(Get-LastLine $fetch.Out)") }
    # refused while main is checked out somewhere, or if it has its own commits: both fine
    $null = Invoke-Git 'fetch origin main:main'
    $after = Get-GitLine 'rev-parse refs/remotes/origin/main'
    $sha = $after.Substring(0, 7)
    $before -eq $after ? "main is already the latest ($sha)" : "got the latest main ($sha)"
  }

  function Invoke-StackUpdate {
    $sync.Cancel = $false
    $before = @{ Phase = $sync.Phase; Message = $sync.Message; Files = $sync.Rows['files'] }
    $sync.StartedAt = Get-Date
    Set-Phase updating 'Checking GitHub for a newer version…'
    Set-Row files busy 'checking GitHub…'
    if ($sync.Integrate) {
      try { $sync.UpdateNote = Get-NewerMain; Write-StackLog "update   $($sync.UpdateNote)" }
      catch {
        $sync.Rows['files'] = $before.Files
        $sync.Phase = $before.Phase
        $sync.Message = $before.Message
        $sync.Notice = "Prisms wasn't updated. $($_.Exception.Message)"
        $sync.Version++
        Write-StackLog "update   declined  $($_.Exception.Message)"
        return
      }
      Invoke-StackStart
      return
    }
    try { $plan = Get-UpdatePlan }
    catch {
      # declined: nothing was touched, so the window goes back to how it was
      $sync.Rows['files'] = $before.Files
      $sync.Phase = $before.Phase
      $sync.Message = $before.Message
      $sync.Notice = "Prisms wasn't updated. $($_.Exception.Message)"
      $sync.Version++
      Write-StackLog "update   declined  $($_.Exception.Message)"
      return
    }
    if ($plan.Current) {
      $sync.UpdateNote = "already the latest ($($plan.Target.Substring(0, 7)))"
    } else {
      try {
        Stop-OwnedServers
        Set-Phase updating 'Updating to the latest version…'
        $changed = Update-Checkout $plan
        if ($changed | Where-Object { $_ -match '(^|/)package\.json$|^pnpm-lock\.yaml$|^pnpm-workspace\.yaml$' }) { Install-Packages }
        $count = [int](Get-GitLine "rev-list --count $($plan.Head)..HEAD")
        $sha = $plan.Target.Substring(0, 7)
        $note = $count ? "updated to $sha ($count new commit$($count -eq 1 ? '' : 's'))" : "switched to main ($sha)"
        if ($changed -contains 'scripts/prisms-stack.ps1') { $note += ' · reopen this window for the new launcher' }
        $sync.UpdateNote = $note
        Write-StackLog "update   $note"
      } catch {
        $row = $_.Exception.Data['row']
        if ($row) { Set-Row $row fail 'failed' }
        else { Write-StackLog "unexpected: $($_ | Out-String)" }
        Set-Phase failed "The update stopped: $($_.Exception.Message)"
        return
      }
    }
    Invoke-StackStart
  }

  # A refresh (new commits) is the same walk: each step is quick when its part
  # is already up, and only what the new code changed is rebuilt or restarted.
  function Invoke-StackStart([string]$Phase = 'starting', [string]$Message = 'Starting Prisms…') {
    $sync.Cancel = $false
    $sync.Owned = Read-StackState
    $sync.StartedAt = Get-Date
    $sync.UpAt = $null
    foreach ($k in $sync.Order) { Set-Row $k pending }
    Set-Phase $Phase $Message
    try {
      Assert-PortsUnreserved
      Step-Files
      Step-Code
      Step-Docker
      Step-Database
      Step-Migrate
      Step-Sync
      Step-Server api
      Step-Server web
      Step-Phone
      $sync.UpAt = Get-Date
      # kept through later refreshes and failures: the last start that got all the way up
      $sync.BootedAt = $sync.UpAt
      $sync.BootTook = [int]($sync.UpAt - $sync.StartedAt).TotalSeconds
      Set-Phase up 'Prisms is up and running'
    } catch [OperationCanceledException] {
      Write-StackLog 'start cancelled'
    } catch {
      $row = $_.Exception.Data['row']
      if ($row) {
        Set-Row $row fail 'failed'
        Set-Phase failed $_.Exception.Message
      } else {
        Write-StackLog "unexpected: $($_ | Out-String)"
        Set-Phase failed "Unexpected error: $($_.Exception.Message)"
      }
    }
  }

  function Invoke-StackStop {
    $sync.Cancel = $false
    $sync.Owned = Read-StackState
    Set-Phase stopping 'Stopping Prisms…'
    $ports = @{ phone = $sync.PhonePort; web = $sync.WebPort; api = $sync.ApiPort }
    foreach ($k in 'phone', 'web', 'api') {
      $port = $ports[$k]
      if (Test-Alive $sync.Owned[$k]) {
        Set-Row $k busy 'stopping…'
        Stop-Tree $sync.Owned[$k].Pid
        Set-Row $k off 'stopped'
      } elseif (Test-Port $port) {
        Set-Row $k warn 'left running (not started here)'
      } else {
        Set-Row $k off 'stopped'
      }
      $sync.Owned[$k] = $null
    }
    $sync.Owned.webMode = $null
    Save-StackState
    if ($sync.Owned.compose) {
      Set-Row sync busy 'stopping…'
      Set-Row db busy 'stopping…'
      $null = Invoke-Logged (Get-WslCommand 'docker compose stop') 120
      Set-Row sync off 'stopped'
      Set-Row db off 'stopped'
      $sync.Owned.compose = $false
      Save-StackState
    } else {
      foreach ($k in 'sync', 'db') {
        $port = $k -eq 'db' ? $sync.DbPort : $sync.SyncPort
        if (Test-Port $port) { Set-Row $k warn 'left running (not started here)' } else { Set-Row $k off 'stopped' }
      }
    }
    Set-Row migrate off
    # released last: `docker compose stop` above still needed WSL awake
    if (Test-Alive $sync.Owned.pin) { Stop-Tree $sync.Owned.pin.Pid }
    $sync.Owned.pin = $null
    Save-StackState
    Set-Row wsl off 'released'
    Set-Row files off
    Set-Phase stopped 'Prisms is stopped'
  }

  # After "up", the window keeps telling the truth: a port that stops answering
  # turns its row red within a few seconds.
  function Invoke-StackMonitor {
    $watch = [ordered]@{ db = $sync.DbPort; sync = $sync.SyncPort; api = $sync.ApiPort; web = $sync.WebPort }
    $down = @(foreach ($k in $watch.Keys) {
        if (Test-Port $watch[$k]) {
          if ($sync.Rows[$k].State -ne 'ok') { Set-Row $k ok "up on :$($watch[$k])" }
        } else {
          if ($sync.Rows[$k].State -ne 'fail') { Set-Row $k fail 'not responding' }
          $k
        }
      })
    # an extra: its own row says when it is gone, the site is not called broken for it
    if ($sync.Rows['phone'].State -eq 'ok' -and -not (Test-Port $sync.PhonePort)) { Set-Row phone warn 'not responding' }
    elseif ($sync.Rows['phone'].State -eq 'warn' -and (Test-PhoneReady)) { Set-Row phone ok $sync.PhoneReady }
    if (-not $down.Count) {
      if ($sync.Phase -ne 'up') { Set-Phase up 'Prisms is up and running' }
    } elseif ($down.Count -eq $watch.Count) {
      if ($sync.Phase -ne 'down') { Set-Phase down 'Every part of Prisms has stopped responding.' }
    } else {
      $msg = (($down | ForEach-Object { $sync.Labels[$_] }) -join ', ') + ' stopped responding.'
      if ($sync.Phase -ne 'degraded' -or $sync.Message -ne $msg) { Set-Phase degraded $msg }
    }
  }

  # New commits, on any branch: once the set has held still for one more look
  # (a run of commits is picked up once, not once each), the site is rebuilt.
  # A start that failed is retried too, so the commit that fixes a broken build
  # brings the site back on its own. A start that never got to look at the
  # code (CodeKey unset) is not: that failure is elsewhere.
  function Watch-Code {
    if (-not $sync.CodeKey) { return }
    $sel = Get-CodeSelection
    if (-not $sel -or $sel.Key -eq $sync.CodeKey) { $sync.PendingKey = $null; return }
    if ($sel.Key -ne $sync.PendingKey) { $sync.PendingKey = $sel.Key; return }
    $sync.PendingKey = $null
    Write-StackLog 'code     new commits'
    $sync.Queue.Enqueue('refresh')
  }

  function Invoke-EngineLoop {
    $next = [datetime]::MinValue
    $nextCode = [datetime]::MinValue
    while ($true) {
      while ($sync.Queue.Count) {
        $cmd = $sync.Queue.Dequeue()
        if ($cmd -eq 'exit') { return }
        try {
          switch ($cmd) {
            'start' { Invoke-StackStart }
            'refresh' { Invoke-StackStart 'refreshing' 'Picking up new commits…' }
            'stop' { Invoke-StackStop }
            'restart' { Invoke-StackStop; Invoke-StackStart }
            'update' { Invoke-StackUpdate }
          }
        } catch {
          Write-StackLog "unexpected: $($_ | Out-String)"
          Set-Phase failed "Unexpected error: $($_.Exception.Message)"
        }
      }
      if (($sync.Phase -in @('up', 'degraded', 'down')) -and ((Get-Date) -ge $next)) {
        try { Invoke-StackMonitor } catch { Write-StackLog "monitor: $($_.Exception.Message)" }
        $next = (Get-Date).AddSeconds(3)
      }
      if ($sync.Integrate -and ($sync.Phase -in @('up', 'degraded', 'down', 'failed')) -and ((Get-Date) -ge $nextCode)) {
        try { Watch-Code } catch { Write-StackLog "watch: $($_.Exception.Message)" }
        $nextCode = (Get-Date).AddSeconds(4)
      }
      Start-Sleep -Milliseconds 200
    }
  }
}
. $Engine

# ── setup ─────────────────────────────────────────────────────────────────────

# Only the two port numbers are read from the gitignored .env — nothing else.
function Read-EnvPort([string]$Name, [int]$Default) {
  try {
    foreach ($line in [IO.File]::ReadAllLines((Join-Path $script:RepoRoot '.env'))) {
      if ($line -match "^\s*$Name\s*=\s*['`"]?(\d+)") { return [int]$Matches[1] }
    }
  } catch { }
  $Default
}

# State lives under the home folder, not AppData. A packaged app (Claude
# Desktop is one) gets a private copy of AppData, so a launch from the desktop
# and a -Stop run from inside such an app would each see their own state file.
function Get-StackStateDir { Join-Path $HOME '.prisms\dev-stack' }

function New-StackSync {
  $stateDir = Get-StackStateDir
  $logDir = Join-Path $stateDir 'logs'
  [void](New-Item -ItemType Directory -Force -Path $logDir)
  $log = Join-Path $logDir 'launcher.log'
  if ((Test-Path -LiteralPath $log) -and (Get-Item -LiteralPath $log).Length -gt 1MB) {
    Move-Item -LiteralPath $log -Destination (Join-Path $logDir 'launcher.previous.log') -Force
  }
  $s = [hashtable]::Synchronized(@{})
  $s.Repo = $script:RepoRoot
  $s.Distro = $Distro
  $s.StateDir = $stateDir
  $s.LogDir = $logDir
  $s.StatePath = Join-Path $stateDir 'state.json'
  # compose publishes these host ports from .env; the API and web are fixed
  $s.DbPort = Read-EnvPort 'PRISMS_POSTGRES_PORT' 5432
  $s.SyncPort = Read-EnvPort 'PRISMS_POWERSYNC_PORT' 8080
  $s.ApiPort = 3001
  $s.WebPort = 5173
  $s.Url = 'http://localhost:5173'
  $s.PhonePort = 8787
  $s.PhoneUrl = 'http://localhost:8787/phone'
  $s.PhoneReady = 'ready · get it at localhost:8787/phone'
  # where the browser reaches PowerSync: read by the dev server, compiled into a build
  $s.SyncUrl = "http://localhost:$($s.SyncPort)"
  # 'build' = the bundle behind `vite preview` (fast loads); 'dev' = Vite's dev server
  $s.WebMode = $Dev ? 'dev' : 'build'
  # main + every active branch, built in a tree of its own (Step-Code), unless
  # this checkout is wanted as it is. The dev server's hot reload is for editing
  # a checkout, so -Dev means that checkout too.
  $s.Integrate = -not ($Dev -or $CheckoutOnly)
  $s.Checkout = $script:Checkout
  $s.TreeDir = Join-Path (Split-Path -Parent $script:RepoRoot) 'prisms-preview'
  # what the servers run from: the tree, or the checkout (set by Step-Code)
  $s.Src = $script:Checkout
  $s.ActiveDays = $ActiveDays
  $s.CodePath = Join-Path $stateDir 'code.json'
  $s.NoHooksDir = Join-Path $stateDir 'no-hooks'
  [void](New-Item -ItemType Directory -Force -Path $s.NoHooksDir)
  $s.CodeKey = $null
  $s.PendingKey = $null
  $s.CodeNote = ''
  # the newest PR and commit in the build (Get-BuildInfo), and the last full start
  $s.BuildInfo = $null
  $s.OpenPrs = @{}
  $s.BootedAt = $null
  $s.BootTook = 0
  # files the servers never load: a merge conflict confined to these doesn't keep a branch off the site
  $s.InertPaths = '(^|/)(e2e|__tests__|tests?|docs|Blueprints)/|\.(test|spec)\.[cm]?[jt]sx?$|\.md$'
  $s.ServerBins = @('apps\server\node_modules\.bin\tsx.cmd', 'apps\web\node_modules\.bin\vite.cmd', 'packages\db\node_modules\.bin\tsx.cmd')
  $s.Order = @('files', 'code', 'wsl', 'db', 'migrate', 'sync', 'api', 'web', 'phone')
  $s.Labels = @{
    files = 'Project files'; code = 'Code'; wsl = 'Docker (WSL)'; db = 'Database'; migrate = 'Migrations'
    sync = 'PowerSync'; api = 'API server'; web = 'Web app'; phone = 'Phone app'
  }
  $s.Rows = [hashtable]::Synchronized(@{})
  foreach ($k in $s.Order) { $s.Rows[$k] = @{ State = 'pending'; Detail = '' } }
  $s.Queue = [Collections.Queue]::Synchronized([Collections.Queue]::new())
  $s.Phase = 'idle'
  $s.Message = ''
  $s.Version = 0
  $s.Cancel = $false
  $s.StartedAt = $null
  $s.UpAt = $null
  $s.Owned = @{ pin = $null; api = $null; web = $null; phone = $null; webMode = $null; webSrc = $null; apiCode = $null; phoneCode = $null; syncRules = $null; compose = $false }
  # the Update button: what it did (shown on the next "ready"), or why it didn't
  $s.UpdateNote = $null
  $s.Notice = $null
  $s
}

function Start-StackWorker {
  $rs = [runspacefactory]::CreateRunspace()
  $rs.Open()
  $rs.SessionStateProxy.SetVariable('sync', $sync)
  $ps = [powershell]::Create()
  $ps.Runspace = $rs
  [void]$ps.AddScript($Engine.ToString() + [Environment]::NewLine + 'Invoke-EngineLoop')
  @{ PowerShell = $ps; Handle = $ps.BeginInvoke() }
}

# The app mark on a white tile (docs/brand/app-icon-light-512.png, drawn by
# apps/web/scripts/render-brand.mjs), as a .ico for the shortcut and the
# window. An .ico may carry PNG frames as they are, so each size is just the
# PNG re-drawn.
function Get-StackIcon {
  # From the tree this copy of the script sits in (the build tree, for the
  # desktop shortcut), so the artwork always comes from the same commit as the
  # script that asks for it. The main checkout may be on an older main that has
  # neither this file nor this line.
  $src = @($script:Checkout, $script:RepoRoot) |
    ForEach-Object { Join-Path $_ 'docs\brand\app-icon-light-512.png' } |
    Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
  if (-not $src) { return $null }
  # Named after a hash of the artwork it is cut from. The cache is reused while
  # its file exists (and Windows caches an icon by path), so a changed mark has
  # to get a new name, or the shortcut keeps showing the old one for good.
  $bytes = [IO.File]::ReadAllBytes($src)
  $hash = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes)).Substring(0, 8).ToLowerInvariant()
  $ico = Join-Path $sync.StateDir "prisms-mark-$hash.ico"
  if (Test-Path -LiteralPath $ico) { return $ico }
  Add-Type -AssemblyName System.Drawing
  # from a copy in memory, so nothing holds the PNG open
  $img = [Drawing.Image]::FromStream([IO.MemoryStream]::new($bytes))
  try {
    $frames = foreach ($size in 16, 24, 32, 48, 64, 128, 256) {
      $bmp = [Drawing.Bitmap]::new($size, $size)
      $g = [Drawing.Graphics]::FromImage($bmp)
      $g.InterpolationMode = 'HighQualityBicubic'
      $g.PixelOffsetMode = 'HighQuality'
      $g.DrawImage($img, 0, 0, $size, $size)
      $g.Dispose()
      $ms = [IO.MemoryStream]::new()
      $bmp.Save($ms, [Drawing.Imaging.ImageFormat]::Png)
      $bmp.Dispose()
      , @($size, $ms.ToArray())
    }
  } finally { $img.Dispose() }
  $out = [IO.MemoryStream]::new()
  $w = [IO.BinaryWriter]::new($out)
  $w.Write([uint16]0); $w.Write([uint16]1); $w.Write([uint16]$frames.Count)
  $offset = 6 + 16 * $frames.Count
  foreach ($f in $frames) {
    $w.Write([byte]($f[0] % 256)); $w.Write([byte]($f[0] % 256))   # 256 is written as 0
    $w.Write([byte]0); $w.Write([byte]0); $w.Write([uint16]1); $w.Write([uint16]32)
    $w.Write([uint32]$f[1].Length); $w.Write([uint32]$offset)
    $offset += $f[1].Length
  }
  foreach ($f in $frames) { $w.Write([byte[]]$f[1]) }
  $w.Flush()
  [IO.File]::WriteAllBytes($ico, $out.ToArray())
  # the icons of earlier artwork are no use to anyone now
  try { Get-ChildItem -LiteralPath $sync.StateDir -Filter 'prisms-mark*.ico' | Where-Object { $_.FullName -ne $ico } | Remove-Item -Force } catch { }
  $ico
}

# conhost --headless: no console window at all, so the status window is the
# whole UI. Started plainly, Windows Terminal would open an empty tab beside it.
function Get-ShortcutArguments([string]$PwshExe, [string]$Script) {
  '--headless "{0}" -NoProfile -STA -ExecutionPolicy Bypass -File "{1}"' -f $PwshExe, $Script
}

# The launcher the desktop shortcut should start. The build tree's own copy, once
# it has one that builds the tree: the launcher is then main + every active
# branch like the site, instead of whatever branch the main checkout happens to
# have checked out (an older one would quietly serve just that checkout).
function Get-ShortcutScript {
  $tree = Join-Path $sync.TreeDir 'scripts\prisms-stack.ps1'
  try { if ($sync.Integrate -and [IO.File]::ReadAllText($tree).Contains('function Step-Code')) { return $tree } } catch { }
  $script:ScriptPath
}

# A moment, said the short way: "today 14:32", "yesterday 09:05", "Mon 14 Dec 18:20".
# -Absolute always gives the date: text that is kept (the shortcut's) goes stale.
function Format-When($When, [switch]$Seconds, [switch]$Absolute) {
  if (-not $When) { return '' }
  $time = $When.ToString($Seconds ? 'HH:mm:ss' : 'HH:mm')
  $days = ((Get-Date).Date - $When.Date).Days
  if (-not $Absolute -and $days -eq 0) { return "today $time" }
  if (-not $Absolute -and $days -eq 1) { return "yesterday $time" }
  $When.ToString('ddd d MMM ') + $time
}

# What the window and the shortcut say about the build: the newest PR on main
# (and any open PRs whose branches are merged in), the newest commit, the last
# full start. Values only; each caller lays them out.
function Get-BuildLines([switch]$Absolute) {
  $i = $sync.BuildInfo
  $pr = 'not known yet'
  $commit = 'not known yet'
  if ($i) {
    if ($i.Pr) { $pr = "#$($i.Pr) · merged $(Format-When $i.PrAt -Absolute:$Absolute)" }
    elseif ($i.CommitAt) { $pr = 'none found on main' }
    if ($i.OpenPrs.Count) { $pr += ' · open: ' + (($i.OpenPrs | ForEach-Object { "#$_" }) -join ', ') }
    if ($i.CommitAt) { $commit = "$(Format-When $i.CommitAt -Absolute:$Absolute) · $($i.CommitFrom) ($($i.CommitSha))" }
  }
  $booted = $sync.BootedAt ? "$(Format-When $sync.BootedAt -Seconds -Absolute:$Absolute) · took $($sync.BootTook) s" : 'not yet'
  [ordered]@{ pr = $pr; commit = $commit; booted = $booted }
}

# Keeps the desktop shortcut current: it starts the launcher Get-ShortcutScript
# names, and shows the icon of the current artwork (a new icon path when that
# changes, so Explorer cannot serve the old picture from its cache). Its hover
# text names the newest PR and commit in the build and when it last came up.
function Update-StackShortcut {
  try {
    $lnk = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Prisms.lnk'
    if (-not (Test-Path -LiteralPath $lnk)) { return }
    $s = (New-Object -ComObject WScript.Shell).CreateShortcut($lnk)
    # only a shortcut that starts this launcher: never one that is someone else's
    $ours = @($script:ScriptPath, (Join-Path $script:RepoRoot 'scripts\prisms-stack.ps1'), (Join-Path $sync.TreeDir 'scripts\prisms-stack.ps1'))
    if (-not ($ours | Where-Object { $s.Arguments -like "*`"$_`"*" })) { return }
    $changed = @()
    $want = Get-ShortcutScript
    # Only ever moved TO the build tree's launcher, never to whichever copy runs
    # now (a worktree's, say); -CheckoutOnly / -Dev leave the target alone.
    $tree = Join-Path $sync.TreeDir 'scripts\prisms-stack.ps1'
    if ($want -eq $tree -and $s.Arguments -notlike "*`"$want`"*" -and $s.Arguments -match '--headless "([^"]+)"') {
      $s.Arguments = Get-ShortcutArguments $Matches[1] $want
      $changed += "now starts $want"
    }
    $ico = Get-StackIcon
    if ($ico -and $s.IconLocation -ne "$ico,0") { $s.IconLocation = "$ico,0"; $changed += 'icon updated' }
    # Only once a start got all the way up; before that the last one's text stands.
    # Not logged: it changes on every start.
    $described = $false
    if ($sync.BootedAt -and $sync.BuildInfo) {
      $l = Get-BuildLines -Absolute
      $desc = "Prisms dev stack · latest PR $($l.pr) · last commit $($l.commit) · booted $($l.booted)"
      # a shortcut's comment holds at most 259 characters
      if ($desc.Length -gt 259) { $desc = $desc.Substring(0, 258) + '…' }
      if ($s.Description -ne $desc) { $s.Description = $desc; $described = $true }
    }
    if (-not $changed.Count -and -not $described) { return }
    $s.Save()
    if (-not $changed.Count) { return }
    [IO.File]::AppendAllText((Join-Path $sync.LogDir 'launcher.log'),
      ('{0:yyyy-MM-dd HH:mm:ss}  shortcut  {1}{2}' -f (Get-Date), ($changed -join ', '), [Environment]::NewLine))
  } catch { }
}

function Install-StackShortcut {
  $pwshExe = (Get-Process -Id $PID).Path   # the pwsh running this, so the shortcut uses the same one
  $lnk = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Prisms.lnk'
  $ico = Get-StackIcon
  $shell = New-Object -ComObject WScript.Shell
  $s = $shell.CreateShortcut($lnk)
  $s.TargetPath = Join-Path $env:SystemRoot 'System32\conhost.exe'
  $s.Arguments = Get-ShortcutArguments $pwshExe (Get-ShortcutScript)
  $s.WorkingDirectory = $script:RepoRoot
  $s.Description = 'Start the Prisms dev stack (works offline)'
  if ($ico) { $s.IconLocation = "$ico,0" }
  $s.Save()
  Write-Host "Shortcut ready: $lnk" -ForegroundColor Green
  Write-Host 'Double-click it to bring Prisms up.' -ForegroundColor DarkGray
}

# ── the window ────────────────────────────────────────────────────────────────

function New-StackWindow {
  Add-Type -AssemblyName System.Windows.Forms, System.Drawing
  $C = @{
    Ink = [Drawing.Color]::FromArgb(17, 24, 39); Dim = [Drawing.Color]::FromArgb(107, 114, 128)
    Line = [Drawing.Color]::FromArgb(229, 231, 235); Soft = [Drawing.Color]::FromArgb(243, 244, 246)
    Blue = [Drawing.Color]::FromArgb(37, 99, 235); Green = [Drawing.Color]::FromArgb(22, 163, 74)
    Amber = [Drawing.Color]::FromArgb(217, 119, 6); Red = [Drawing.Color]::FromArgb(220, 38, 38)
    Grey = [Drawing.Color]::FromArgb(156, 163, 175); White = [Drawing.Color]::White
  }
  $form = [Windows.Forms.Form]::new()
  $form.Text = $script:WindowTitle
  # Laid out by hand at the screen's scale. Fonts are in points and scale on
  # their own; `P` scales the pixel spacing to match.
  $form.AutoScaleMode = 'None'
  $k = $form.DeviceDpi / 96.0
  function Px([double]$v) { [int][math]::Round($v * $k) }
  function Pad([double]$l, [double]$t, [double]$r, [double]$b) { [Windows.Forms.Padding]::new((Px $l), (Px $t), (Px $r), (Px $b)) }
  function New-Label([string]$Text, $Color, $Font) {
    $l = [Windows.Forms.Label]::new()
    $l.Text = $Text
    $l.AutoSize = $true
    $l.ForeColor = $Color
    $l.Font = $Font
    $l.Anchor = 'Left'
    $l.Margin = Pad 0 3 8 3
    $l
  }
  function New-Button([string]$Text) {
    $b = [Windows.Forms.Button]::new()
    $b.Text = $Text
    $b.AutoSize = $true
    $b.AutoSizeMode = 'GrowAndShrink'
    $b.FlatStyle = 'Flat'
    $b.FlatAppearance.BorderSize = 0
    $b.UseVisualStyleBackColor = $false
    $b.BackColor = $C.Soft
    $b.ForeColor = $C.Ink
    $b.Padding = Pad 10 4 10 4
    $b.Margin = Pad 0 0 8 0
    $b.Cursor = [Windows.Forms.Cursors]::Hand
    $b
  }
  $fBody = [Drawing.Font]::new('Segoe UI', 10)
  $fSmall = [Drawing.Font]::new('Segoe UI', 9)
  # Segoe UI Symbol for the status marks: plain Segoe UI may lack them, and a
  # missing glyph renders as an empty box.
  $fMark = [Drawing.Font]::new('Segoe UI Symbol', 10)

  $form.Font = $fBody
  $form.BackColor = $C.White
  $form.FormBorderStyle = 'FixedSingle'
  $form.MaximizeBox = $false
  $form.StartPosition = 'CenterScreen'
  $form.AutoSize = $true
  $form.AutoSizeMode = 'GrowAndShrink'
  $form.Padding = Pad 0 0 22 16
  $ico = Get-StackIcon
  if ($ico) { try { $form.Icon = [Drawing.Icon]::new($ico) } catch { } }

  $root = [Windows.Forms.TableLayoutPanel]::new()
  $root.AutoSize = $true
  $root.AutoSizeMode = 'GrowAndShrink'
  $root.ColumnCount = 1
  $root.Location = [Drawing.Point]::new((Px 22), (Px 16))
  $root.MinimumSize = [Drawing.Size]::new((Px 400), 0)
  $form.Controls.Add($root)

  $head = [Windows.Forms.FlowLayoutPanel]::new()
  $head.AutoSize = $true
  $head.WrapContents = $false
  $head.Margin = Pad 0 0 0 0
  $png = Join-Path $script:RepoRoot 'apps\web\public\icon-mark-192.png'
  if (Test-Path -LiteralPath $png) {
    $logo = [Windows.Forms.PictureBox]::new()
    # from a copy in memory: Image.FromFile keeps the file locked for as long as
    # the window is open, and the Update button has to be able to replace it
    $logo.Image = [Drawing.Image]::FromStream([IO.MemoryStream]::new([IO.File]::ReadAllBytes($png)))
    $logo.SizeMode = 'Zoom'
    $logo.Size = [Drawing.Size]::new((Px 28), (Px 28))
    $logo.Margin = Pad 0 2 10 0
    $head.Controls.Add($logo)
  }
  $title = New-Label 'Prisms' $C.Ink ([Drawing.Font]::new('Segoe UI Semibold', 15))
  $title.Margin = Pad 0 0 6 0
  $tag = New-Label 'local dev stack · works offline' $C.Dim $fSmall
  $tag.Margin = Pad 0 9 0 0
  $head.Controls.AddRange(@($title, $tag))
  $root.Controls.Add($head)

  $grid = [Windows.Forms.TableLayoutPanel]::new()
  $grid.AutoSize = $true
  $grid.ColumnCount = 3
  $grid.Margin = Pad 0 12 0 4
  $rows = @{}
  foreach ($key in $sync.Order) {
    $mark = New-Label '○' $C.Grey $fMark
    $mark.Margin = Pad 0 3 6 3
    $name = New-Label $sync.Labels[$key] $C.Ink $fBody
    $name.MinimumSize = [Drawing.Size]::new((Px 116), 0)
    $detail = New-Label '' $C.Dim $fBody
    $grid.Controls.AddRange(@($mark, $name, $detail))
    $rows[$key] = @{ Mark = $mark; Detail = $detail }
  }
  # the phone's row opens the page that puts the app on a phone
  $rows['phone'].Detail.Add_Click({ if ($sync.Rows['phone'].State -eq 'ok') { Start-Process $sync.PhoneUrl } })
  # What the build holds and when it last came up, under the parts, in the
  # same columns (no mark) and a step quieter.
  $info = @{}
  $first = $true
  foreach ($pair in @(@('pr', 'Latest PR'), @('commit', 'Last commit'), @('booted', 'Booted'))) {
    $blank = New-Label '' $C.Grey $fMark
    $name = New-Label $pair[1] $C.Dim $fSmall
    $name.MinimumSize = [Drawing.Size]::new((Px 116), 0)
    $value = New-Label '' $C.Ink $fSmall
    if ($first) { foreach ($l in $blank, $name, $value) { $l.Margin = Pad 0 12 8 2 } }
    else { foreach ($l in $blank, $name, $value) { $l.Margin = Pad 0 2 8 2 } }
    $first = $false
    $grid.Controls.AddRange(@($blank, $name, $value))
    $info[$pair[0]] = $value
  }
  $root.Controls.Add($grid)

  $rule = [Windows.Forms.Panel]::new()
  $rule.Height = [math]::Max(1, (Px 1))
  $rule.BackColor = $C.Line
  $rule.Anchor = 'Left, Right'
  $rule.Margin = Pad 0 8 0 10
  $root.Controls.Add($rule)

  $bannerRow = [Windows.Forms.FlowLayoutPanel]::new()
  $bannerRow.AutoSize = $true
  $bannerRow.WrapContents = $false
  $bannerRow.Margin = Pad 0 0 0 0
  $glyph = New-Label '' $C.Ink ([Drawing.Font]::new('Segoe UI Symbol', 13))
  $glyph.Margin = Pad 0 0 4 0
  $banner = New-Label '' $C.Ink ([Drawing.Font]::new('Segoe UI Semibold', 12.5))
  $banner.Margin = Pad 0 0 0 0
  $bannerRow.Controls.AddRange(@($glyph, $banner))
  $root.Controls.Add($bannerRow)

  $sub = New-Label '' $C.Dim $fSmall
  $sub.MaximumSize = [Drawing.Size]::new((Px 400), 0)   # long errors wrap instead of widening the window
  $sub.Margin = Pad 0 2 0 0
  $root.Controls.Add($sub)

  $link = [Windows.Forms.LinkLabel]::new()
  $link.Text = $sync.Url
  $link.AutoSize = $true
  $link.Font = [Drawing.Font]::new('Segoe UI', 11.5)
  $link.LinkColor = $C.Blue
  $link.ActiveLinkColor = $C.Blue
  $link.DisabledLinkColor = $C.Grey
  $link.LinkBehavior = 'HoverUnderline'
  $link.Margin = Pad 0 10 0 0
  $link.Enabled = $false
  $root.Controls.Add($link)

  $bar = [Windows.Forms.FlowLayoutPanel]::new()
  $bar.AutoSize = $true
  $bar.WrapContents = $false
  $bar.Margin = Pad 0 16 0 0
  $open = New-Button 'Open Prisms'
  $toggle = New-Button 'Stop'
  $update = New-Button 'Update'
  $logs = New-Button 'Logs'
  $bar.Controls.AddRange(@($open, $toggle, $update, $logs))
  $root.Controls.Add($bar)
  $tips = [Windows.Forms.ToolTip]::new()
  $tips.AutoPopDelay = 20000
  $tips.SetToolTip($update, ($sync.Integrate ? 'Get the newest main from GitHub, then rebuild with every active branch on top' : 'Get the newest version from GitHub, rebuild and restart'))

  @{ Form = $form; Rows = $rows; Info = $info; Glyph = $glyph; Banner = $banner; Sub = $sub; Link = $link
    Open = $open; Toggle = $toggle; Update = $update; Logs = $logs; Colors = $C; Tips = $tips; CodeNote = $null }
}

function Update-StackWindow($Ui) {
  $C = $Ui.Colors
  $tone = @{ pending = $C.Grey; busy = $C.Amber; ok = $C.Green; warn = $C.Amber; fail = $C.Red; off = $C.Grey }
  foreach ($key in $sync.Order) {
    $r = $sync.Rows[$key]
    $row = $Ui.Rows[$key]
    $row.Mark.Text = ($r.State -in @('pending', 'off')) ? '○' : '●'
    $row.Mark.ForeColor = $tone[$r.State]
    $row.Detail.Text = $r.Detail
    $row.Detail.ForeColor = $r.State -eq 'fail' ? $C.Red : $C.Dim
  }
  $phone = $Ui.Rows['phone'].Detail
  $canOpen = $sync.Rows['phone'].State -eq 'ok'
  if ($canOpen) { $phone.ForeColor = $C.Blue }
  $phone.Cursor = $canOpen ? [Windows.Forms.Cursors]::Hand : [Windows.Forms.Cursors]::Default
  $lines = Get-BuildLines
  foreach ($k in $lines.Keys) { $Ui.Info[$k].Text = $lines[$k] }
  # which branches the site is built from, on hover
  if ($Ui.CodeNote -ne $sync.CodeNote) {
    $Ui.CodeNote = $sync.CodeNote
    $Ui.Tips.SetToolTip($Ui.Rows['code'].Detail, $sync.CodeNote)
  }
  $phase = $sync.Phase
  $glyph, $text, $color, $sub = switch ($phase) {
    'starting' {
      $s = [int]((Get-Date) - $sync.StartedAt).TotalSeconds
      '', 'Starting Prisms…', $C.Ink, ('Started {0:HH:mm} · {1} s so far' -f $sync.StartedAt, $s)
    }
    'refreshing' {
      $s = [int]((Get-Date) - $sync.StartedAt).TotalSeconds
      '', 'Picking up new commits…', $C.Ink, ('Rebuilding what they changed · {0} s so far' -f $s)
    }
    'updating' {
      $s = [int]((Get-Date) - $sync.StartedAt).TotalSeconds
      '', 'Updating Prisms…', $C.Ink, ('{0} · {1} s so far' -f $sync.Message, $s)
    }
    'up' {
      $took = [int]($sync.UpAt - $sync.StartedAt).TotalSeconds
      '✓', 'Prisms is up and running', $C.Green, ('Up since {0:HH:mm} · took {1} s to start' -f $sync.UpAt, $took)
    }
    'failed' { '✗', "Prisms didn't start", $C.Red, $sync.Message }
    'degraded' { '⚠', 'Part of Prisms stopped', $C.Amber, $sync.Message }
    'down' { '✗', 'Prisms has stopped', $C.Red, $sync.Message }
    'stopping' { '', 'Stopping Prisms…', $C.Ink, '' }
    'stopped' { '', 'Prisms is stopped', $C.Ink, 'Nothing is running. Start brings it back up.' }
    default { '', 'Getting ready…', $C.Ink, '' }
  }
  $Ui.Glyph.Text = $glyph
  $Ui.Glyph.ForeColor = $color
  $Ui.Glyph.Visible = [bool]$glyph
  $Ui.Banner.Text = $text
  $Ui.Banner.ForeColor = $color
  $Ui.Sub.Text = $sub
  $live = $phase -in 'up', 'degraded'
  $Ui.Link.Enabled = $live
  $Ui.Open.Enabled = $live
  $Ui.Open.BackColor = $live ? $C.Blue : $C.Soft
  $Ui.Open.ForeColor = $live ? $C.White : $C.Grey
  $Ui.Toggle.Text = switch ($phase) {
    { $_ -in 'starting', 'refreshing', 'up', 'stopping' } { 'Stop' }
    'degraded' { 'Restart' }
    { $_ -in 'failed', 'down' } { 'Start again' }
    default { 'Start' }
  }
  $Ui.Toggle.Enabled = $phase -notin 'stopping', 'updating'
  # an update restarts the stack itself, so not while it is already moving
  $busy = $phase -in 'starting', 'refreshing', 'stopping', 'updating'
  $Ui.Update.Enabled = -not $busy
  $Ui.Update.ForeColor = $busy ? $C.Grey : $C.Ink
}

function Show-StackWindow {
  Add-Type -AssemblyName System.Windows.Forms, System.Drawing
  # before any window exists, or it does nothing
  try { [void][Windows.Forms.Application]::SetHighDpiMode([Windows.Forms.HighDpiMode]::PerMonitorV2) } catch { }
  [Windows.Forms.Application]::EnableVisualStyles()
  $script:Ui = New-StackWindow
  $script:ShownVersion = -1
  $script:LastPhase = ''
  $script:CloseAfterStop = $false
  $script:AllowClose = $false
  $form = $script:Ui.Form

  $script:Ui.Link.Add_LinkClicked({ Start-Process $sync.Url })
  $script:Ui.Open.Add_Click({ Start-Process $sync.Url })
  $script:Ui.Logs.Add_Click({ Start-Process explorer.exe $sync.LogDir })
  # Update starts at once, no confirmation: it only ever moves forward to
  # origin/main, and it declines on its own (saying why) rather than touch
  # uncommitted work or an unmerged branch.
  $script:Ui.Update.Add_Click({
      if ($sync.Phase -in 'starting', 'refreshing', 'stopping', 'updating') { return }
      $sync.Queue.Enqueue('update')
    })
  $script:Ui.Toggle.Add_Click({
      switch ($sync.Phase) {
        'starting' { $sync.Cancel = $true; $sync.Queue.Enqueue('stop') }
        'refreshing' { $sync.Cancel = $true; $sync.Queue.Enqueue('stop') }
        'up' { $sync.Queue.Enqueue('stop') }
        'degraded' { $sync.Queue.Enqueue('restart') }
        'stopping' { }
        default { $sync.Queue.Enqueue('start') }
      }
    })

  $form.Add_FormClosing({
      param($source, $e)
      if ($script:AllowClose) { return }
      # never stand between Windows and a shutdown, or Task Manager and its job
      if ($e.CloseReason -in 'WindowsShutDown', 'TaskManagerClosing') { return }
      # cutting git or pnpm off halfway would leave the checkout in pieces
      if ($sync.Phase -eq 'updating') {
        [void][Windows.Forms.MessageBox]::Show($script:Ui.Form, 'Prisms is updating. Close this window once it has finished.', 'Prisms', 'OK', 'Information')
        $e.Cancel = $true
        return
      }
      $ours = (Test-Alive $sync.Owned.api) -or (Test-Alive $sync.Owned.web) -or (Test-Alive $sync.Owned.phone) -or (Test-Alive $sync.Owned.pin)
      if (-not $ours) { return }
      $answer = [Windows.Forms.MessageBox]::Show($script:Ui.Form,
        "Stop Prisms as well?`n`nYes: stop it now.`nNo: leave it running in the background. Open Prisms again to stop it later.",
        'Prisms', 'YesNoCancel', 'Question')
      if ($answer -eq 'Yes') {
        $e.Cancel = $true
        $script:CloseAfterStop = $true
        if ($sync.Phase -in 'starting', 'refreshing') { $sync.Cancel = $true }
        $sync.Queue.Enqueue('stop')
      } elseif ($answer -eq 'Cancel') {
        $e.Cancel = $true
      }
    })

  $timer = [Windows.Forms.Timer]::new()
  $timer.Interval = 200
  $timer.Add_Tick({
      $phase = $sync.Phase
      # while starting, the elapsed seconds tick even when nothing else moved
      if ($sync.Version -ne $script:ShownVersion -or $phase -in 'starting', 'refreshing') {
        $script:ShownVersion = $sync.Version
        Update-StackWindow $script:Ui
        if ($phase -eq 'up' -and $script:LastPhase -ne 'up') {
          # behind another window, this flashes the taskbar button instead; not
          # after a refresh, which would be every commit
          if ($script:LastPhase -ne 'refreshing') { $script:Ui.Form.Activate() }
          # the build tree may only now hold the launcher the shortcut should start
          Update-StackShortcut
        }
        $script:LastPhase = $phase
      }
      if ($script:CloseAfterStop -and $phase -eq 'stopped') {
        $script:AllowClose = $true
        $script:Ui.Form.Close()
      }
      # an update that declined says why, once
      $notice = $sync.Notice
      if ($notice) {
        $sync.Notice = $null
        [void][Windows.Forms.MessageBox]::Show($script:Ui.Form, $notice, 'Prisms', 'OK', 'Warning')
      }
    })
  $form.Add_Shown({ $script:Ui.Form.Activate(); $timer.Start() })
  Update-StackWindow $script:Ui
  [Windows.Forms.Application]::Run($form)
  $timer.Stop()
}

# ── the console ───────────────────────────────────────────────────────────────

function Watch-StackConsole {
  $mark = @{ busy = '…'; ok = '✓'; warn = '!'; fail = '✗'; off = '·' }
  $color = @{ busy = 'DarkYellow'; ok = 'Green'; warn = 'Yellow'; fail = 'Red'; off = 'DarkGray' }
  $shown = @{}
  $stopping = $false
  Write-Host 'Prisms · local dev stack' -ForegroundColor Cyan
  while ($true) {
    foreach ($key in $sync.Order) {
      $r = $sync.Rows[$key]
      $seen = "$($r.State)|$($r.Detail)"
      # a row that merely went blank (stopped, nothing to say) is not news
      $blank = $r.State -eq 'off' -and -not $r.Detail
      if ($r.State -ne 'pending' -and -not $blank -and $shown[$key] -ne $seen) {
        $shown[$key] = $seen
        Write-Host ('  {0} {1,-14} {2}' -f $mark[$r.State], $sync.Labels[$key], $r.Detail) -ForegroundColor $color[$r.State]
      }
    }
    if ($sync.Notice) {
      Write-Host "  $($sync.Notice)" -ForegroundColor Yellow
      return
    }
    switch ($sync.Phase) {
      'up' {
        if (-not $stopping) {
          $u = $sync.Url
          $esc = [char]27
          Write-Host ''
          Write-Host '  Prisms is up and running: ' -ForegroundColor Green -NoNewline
          # OSC 8: a real link in Windows Terminal; other consoles show the URL
          Write-Host "$esc]8;;$u$esc\$u$esc]8;;$esc\" -ForegroundColor Cyan
          Write-Host '  Press Enter to stop it, or close this window to leave it running.' -ForegroundColor DarkGray
          [void][Console]::ReadLine()
          $stopping = $true
          $sync.Queue.Enqueue('stop')
        }
      }
      'failed' {
        Write-Host "  $($sync.Message)" -ForegroundColor Red
        Write-Host "  Logs: $($sync.LogDir)" -ForegroundColor DarkGray
        return
      }
      'stopped' { if ($stopping) { Write-Host '  Stopped.' -ForegroundColor DarkGray; return } }
    }
    Start-Sleep -Milliseconds 250
  }
}

# ── main ──────────────────────────────────────────────────────────────────────

# A second launch brings the open window forward instead of starting the stack twice.
function Show-ExistingWindow {
  $other = Get-Process -Name pwsh -ErrorAction SilentlyContinue |
    Where-Object { $_.Id -ne $PID -and $_.MainWindowTitle -eq $script:WindowTitle } | Select-Object -First 1
  if ($other) {
    Add-Type -Namespace PrismsStack -Name Native -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
'@
    [void][PrismsStack.Native]::ShowWindowAsync($other.MainWindowHandle, 9)   # SW_RESTORE
    [void][PrismsStack.Native]::SetForegroundWindow($other.MainWindowHandle)
  } elseif ($NoGui) {
    Write-Host 'Another Prisms launcher is already running.' -ForegroundColor Yellow
  } else {
    Add-Type -AssemblyName System.Windows.Forms
    [void][Windows.Forms.MessageBox]::Show('Another Prisms launcher is already running (in a console).', 'Prisms')
  }
}

function Invoke-Main {
  $script:sync = New-StackSync
  if ($InstallShortcut) { Install-StackShortcut; return }
  if ($Stop) {
    $sync.Owned = Read-StackState
    $o = $sync.Owned
    if (-not ((Test-Alive $o.api) -or (Test-Alive $o.web) -or (Test-Alive $o.pin) -or $o.compose)) {
      Write-Host 'Nothing to stop: no earlier launch left anything running.'
      return
    }
    Invoke-StackStop
    foreach ($key in 'web', 'api', 'sync', 'db', 'wsl') {
      Write-Host ('  {0,-14} {1}' -f $sync.Labels[$key], $sync.Rows[$key].Detail)
    }
    return
  }
  $created = $false
  $script:Mutex = [Threading.Mutex]::new($true, 'Local\PrismsDevStack', [ref]$created)
  if (-not $created) { Show-ExistingWindow; return }
  $worker = $null
  Update-StackShortcut
  try {
    $worker = Start-StackWorker
    $sync.Queue.Enqueue($Update ? 'update' : 'start')
    if ($NoGui) { Watch-StackConsole } else { Show-StackWindow }
  } finally {
    $sync.Queue.Enqueue('exit')
    $done = -not $worker -or $worker.Handle.AsyncWaitHandle.WaitOne(3000)
    try { $script:Mutex.ReleaseMutex() } catch { }
    # Mid-step, the worker may not get to `exit` for minutes, and its thread
    # would hold the process open that long. Servers it already started carry
    # on regardless: they are recorded in the state file for the next launch.
    if (-not $done) { [Environment]::Exit(0) }
  }
}

# Dot-sourced (by a test, say), it only defines the functions above.
if ($MyInvocation.InvocationName -ne '.') {
  try { Invoke-Main }
  catch {
    $msg = "The Prisms launcher hit an error:`n`n$($_.Exception.Message)"
    try {
      $dir = Join-Path (Get-StackStateDir) 'logs'
      [void](New-Item -ItemType Directory -Force -Path $dir)
      [IO.File]::AppendAllText((Join-Path $dir 'launcher.log'), "$(Get-Date -Format s)  fatal: $($_ | Out-String)")
    } catch { }
    if ($NoGui -or $Stop -or $InstallShortcut) { Write-Error $msg }
    else {
      Add-Type -AssemblyName System.Windows.Forms
      [void][Windows.Forms.MessageBox]::Show($msg, 'Prisms', 'OK', 'Error')
    }
    exit 1
  }
}
