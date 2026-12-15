# push-to-yb-zhai.ps1 — 统一推送助手（本机适配版）
#
# 把推送硬规则固化成脚本：只推 yb-zhai、绝不碰官方上游、clone 项目只推自己的数据、
# DNS 污染先探活真实 IP、判成败只看 $LASTEXITCODE。
#
# 规则来源：同目录 push-rules-reader.mjs（本地配置 + 环境变量，兜底 yb-zhai + SSH）。
#
# 用法：
#   # 1) 先看计划（默认 DryRun，不推送）—— 任何仓库都先跑这个
#   powershell -NoProfile -ExecutionPolicy Bypass -File `
#       D:\DSHN\agent-memory\push-to-yb-zhai.ps1 `
#       -RepoDir 'D:\DSHN\agent-memory' -RepoName 'agent-memory' -DryRun
#
#   # 2) 确认无误后才真推送
#   powershell -NoProfile -ExecutionPolicy Bypass -File `
#       D:\DSHN\agent-memory\push-to-yb-zhai.ps1 `
#       -RepoDir 'D:\DSHN\agent-memory' -RepoName 'agent-memory' -Execute
#
#   # 3) DNS 污染时指定探活到的真实 IP（见 README / 知识外挂 §六）
#       ... -Execute -SshHostIP 20.205.243.166
#
# 参数：
#   -RepoDir          仓库目录（默认 D:\DSHN\agent-memory）
#   -RepoName         自己的仓库名，不含 owner（默认 agent-memory）
#   -Branch           分支（默认当前分支）
#   -ForceOwnContentOnly  clone 项目专用：开启「只推自己的数据」硬检查
#   -Https            回退到 HTTPS URL（覆盖 SSH 优先偏好）
#   -SshHostIP        推送时注入的真实 IP（DNS 污染绕行）
#   -DryRun / -Execute 只检查 / 真推送
#
# 退出码：
#   0 = 成功（DryRun 检查通过，或 Execute 推送成功）
#   1 = 参数/环境错误
#   4 = SSH 探活无可用 IP（指定 -SshHostIP 时连不上）
#   5 = clone 项目落后官方（-ForceOwnContentOnly 时拒绝推）
#   6 = remote 校验失败（无指向 yb-zhai 的 remote）
#   其他 = git 自身退出码（看 $LASTEXITCODE）

param(
  [Parameter(Mandatory = $false)][string]$RepoDir = "D:\DSHN\agent-memory",
  [Parameter(Mandatory = $false)][string]$RepoName = "agent-memory",
  [Parameter(Mandatory = $false)][string]$Branch = "",
  [Parameter(Mandatory = $false)][switch]$ForceOwnContentOnly,
  [Parameter(Mandatory = $false)][switch]$Https,
  [Parameter(Mandatory = $false)][string]$SshHostIP = "",
  [Parameter(Mandatory = $false)][switch]$DryRun,
  [Parameter(Mandatory = $false)][switch]$Execute
)

$ErrorActionPreference = 'Stop'

# 只允许 DryRun / Execute 二选一（默认 DryRun）
if ($DryRun -and $Execute) { Write-Error "DryRun 与 Execute 互斥"; exit 1 }
if (-not $Execute) { $DryRun = $true }

# -Https 与 -SshHostIP 冲突：HTTPS 走不了 SSH 的 HostName 注入
if ($Https -and $SshHostIP) {
  Write-Warning "-Https 与 -SshHostIP 同时给定：将走 HTTPS，忽略 -SshHostIP。"
  $SshHostIP = ""
}

# 规范化路径
$RepoDir = (Resolve-Path $RepoDir).Path
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path

# node 路径：DSH 内置（PATH 无 node）
$Node = "D:\DeepSeek Harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe"
if (-not (Test-Path $Node)) {
  # 回退：尝试 PATH 上的 node
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if ($cmd) { $Node = $cmd.Source } else { Write-Error "找不到 node（内置路径不存在且 PATH 无 node）"; exit 1 }
}

# ── 读规则（owner + preferSSH）───────────────────────────────────────────
$reader = Join-Path $ScriptDir "push-rules-reader.mjs"
if (-not (Test-Path $reader)) { Write-Error "找不到 push-rules-reader.mjs（应在 $ScriptDir）"; exit 1 }

$ruleJson = & $Node $reader 2>$null
$rule = $ruleJson | ConvertFrom-Json
$Owner = $rule.owner
$PreferSSH = $rule.preferSSH
if ($Https) { $PreferSSH = $false }

# ── 进入仓库并校验 ────────────────────────────────────────────────────────
if (-not (Test-Path (Join-Path $RepoDir ".git"))) {
  Write-Host "[push] $RepoDir 不是 git 仓库，中止。" -ForegroundColor Red
  exit 1
}
Push-Location $RepoDir

# 当前分支
if (-not $Branch) {
  $Branch = (& git branch --show-current 2>$null).Trim()
  if (-not $Branch) { Write-Error "取不到当前分支"; Pop-Location; exit 1 }
}

# remote 校验：必须存在指向 yb-zhai 的 remote（按 URL 识别）
$remotes = & git remote -v 2>$null
$targetRemote = $null
$remoteLines = @($remotes)
for ($i = 0; $i -lt $remoteLines.Count; $i++) {
  $line = $remoteLines[$i]
  if ($line -match "^\S+\s+(\S+)\s+\(push\)$") {
    $url = $Matches[1]
    if ($url -match [regex]::Escape($Owner)) {
      $targetRemote = ($line -split '\s+')[0]
      break
    }
  }
}
if (-not $targetRemote) {
  Write-Host "[push] 未找到指向 $Owner 的 remote。先 add remote 再推。当前 remote：" -ForegroundColor Red
  & git remote -v
  Pop-Location
  exit 6
}

# ── clone 项目「只推自己的数据」硬检查 ────────────────────────────────────
if ($ForceOwnContentOnly) {
  # 若存在官方 upstream，且本地落后 upstream，说明会携带官方历史 → 拒绝
  $upstream = (& git remote -v 2>$null | Select-String "upstream" | Select-Object -First 1)
  if ($upstream) {
    & git fetch upstream 2>$null
    $behind = (& git rev-list --left-right --count "upstream/$Branch...$Branch" 2>$null)
    if ($LASTEXITCODE -eq 0 -and $behind) {
      $parts = ($behind -split '\s+') | Where-Object { $_ }
      if ($parts.Count -ge 1 -and [int]$parts[0] -gt 0) {
        Write-Host "[push] 本地落后官方 upstream（会携带官方历史），拒绝推送（exit 5）。" -ForegroundColor Red
        Pop-Location
        exit 5
      }
    }
  }
}

# ── 决定 remote URL（SSH 或 HTTPS）────────────────────────────────────────
if ($PreferSSH) {
  $pushUrl = "git@github.com:$Owner/$RepoName.git"
} else {
  $pushUrl = "https://github.com/$Owner/$RepoName.git"
}

Write-Host "[push] 仓库:     $RepoDir"
Write-Host "[push] 分支:     $Branch"
Write-Host "[push] remote:   $targetRemote ($pushUrl)"
Write-Host "[push] 模式:     $(if ($DryRun) { 'DryRun（不推送）' } else { 'Execute（真推送）' })"
Write-Host ""

if ($DryRun) {
  # 只做检查，不推送
  & git status -sb
  & git log --oneline -3 2>$null
  Write-Host ""
  Write-Host "[push] DryRun 完成：remote 校验通过（$targetRemote → $Owner）。" -ForegroundColor Green
  Write-Host "       确认无误后加 -Execute 真推送。"
  Pop-Location
  exit 0
}

# ── Execute：真推送 ────────────────────────────────────────────────────────
# -Https 真正生效：push 前临时把 remote URL 切到 https，push 后恢复（或进程结束自动恢复）
$originalUrl = $null
if ($Https) {
  $originalUrl = (& git remote get-url $targetRemote 2>$null).Trim()
  & git remote set-url $targetRemote $pushUrl 2>$null
  if ($LASTEXITCODE -ne 0) { Write-Error "切换 remote URL 失败"; Pop-Location; exit 1 }
  Write-Host "[push] 已临时切换 $targetRemote → $pushUrl"
}

if ($PreferSSH -and $SshHostIP) {
  # DNS 污染绕行：先探活该 IP 是否认证通过，再注入推送
  # 注意：ssh 探活失败会写 stderr，EAP=Stop 会把 2>&1 提升成终止错误；
  # 这里临时切 Continue，判成败只看 $LASTEXITCODE（见知识外挂 §一坑 3）。
  Write-Host "[push] SSH 探活 HostName=$SshHostIP ..."
  $oldEap = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  $probe = ssh -o StrictHostKeyChecking=no -o HostKeyAlias=github.com -o HostName=$SshHostIP -o ConnectTimeout=12 -o BatchMode=yes -T git@github.com 2>&1
  $probeCode = $LASTEXITCODE
  $ErrorActionPreference = $oldEap
  if ($probeCode -ne 0 -or ($probe -join '') -notmatch 'successfully authenticated') {
    Write-Host "[push] SSH 探活失败：$SshHostIP 不可用（未返回 successfully authenticated）。" -ForegroundColor Red
    Write-Host "       请按知识外挂 §六 重新探活真实 IP，换一个再试。"
    Pop-Location
    exit 4
  }
  Write-Host "[push] SSH 探活通过：$SshHostIP"
  $env:GIT_SSH_COMMAND = "ssh -o StrictHostKeyChecking=no -o HostKeyAlias=github.com -o HostName=$SshHostIP -o ConnectTimeout=20"
}

# 推送（判成败只看 $LASTEXITCODE，丢弃 stderr 避免 PS 5.1 伪 exit 1）
# 注意：git push 成功也写 stderr（To github.com:... / Everything up-to-date），
# EAP=Stop 会把它提升成终止错误 → 临时切 Continue，只信 $LASTEXITCODE（见 §一坑 3/4）。
$oldEapPush = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
& git push $targetRemote "$Branch" 2>$null
$code = $LASTEXITCODE
$ErrorActionPreference = $oldEapPush

# 清理：恢复 remote URL + 清环境变量
if ($Https -and $originalUrl) {
  & git remote set-url $targetRemote $originalUrl 2>$null
}
if ($PreferSSH -and $SshHostIP) {
  Remove-Item Env:\GIT_SSH_COMMAND -ErrorAction SilentlyContinue
}

if ($code -eq 0) {
  Write-Host "[push] 推送成功（exit 0）。" -ForegroundColor Green
  # 事后核对：本地与远端是否对齐（期望 "0  0"）
  $aligned = (& git rev-list --left-right --count "$targetRemote/$Branch...$Branch" 2>$null)
  $alignedClean = ($aligned -join ' ').Trim() -replace '\s+', ' '
  if ($alignedClean -eq '0 0') {
    Write-Host "[push] 对齐核对通过：$targetRemote/$Branch ↔ $Branch 为 0 0。" -ForegroundColor Green
  } else {
    Write-Warning "[push] 对齐核对异常：rev-list 结果 '$alignedClean'（期望 '0 0'），请人工确认远端是否已同步。"
  }
} else {
  Write-Host "[push] 推送失败（exit $code）。" -ForegroundColor Red
  Write-Host "       若是 SSH 连接失败，先按知识外挂 §六 探活真实 IP，再加 -SshHostIP 重试。"
}

Pop-Location
exit $code
