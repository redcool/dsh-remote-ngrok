param(
  [int]$Port = 3201,
  [switch]$Stop,
  [switch]$Foreground
)
# ============================================================
# Web AG Multi-Harness 独立实验服启动器（默认 127.0.0.1:3201）
# - 完全隔离状态目录：H:\Works\dsh-remote\tmp\exp-<Port>\
# - 关闭 auto-driver / 收件箱哨兵 / 定时归档 / 重载监听，绝不影响 3200 / 3080 生产工作室
# - 用法：
#     powershell -ExecutionPolicy Bypass -File .\start_exp_3201.ps1
#     powershell -ExecutionPolicy Bypass -File .\start_exp_3201.ps1 -Stop
# ============================================================

$ErrorActionPreference = 'Stop'
$rootDir  = Split-Path -Parent $MyInvocation.MyCommand.Path
$cfgFile  = Join-Path $rootDir 'config.json'
$stateDir = Join-Path $rootDir ("tmp\exp-" + $Port)
$pidFile  = Join-Path $stateDir 'exp.pid'

if ($Stop) {
  if (Test-Path $pidFile) {
    $oldPid = [int](Get-Content $pidFile -Raw).Trim()
    try {
      Stop-Process -Id $oldPid -Force -ErrorAction Stop
      Write-Host ("[exp:" + $Port + "] 已停止实验进程 PID=" + $oldPid) -ForegroundColor Yellow
    } catch {
      Write-Host ("[exp:" + $Port + "] 进程 PID=" + $oldPid + " 已不在运行") -ForegroundColor Gray
    }
    Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
  } else {
    Write-Host ("[exp:" + $Port + "] 未找到运行中的 PID 文件：" + $pidFile) -ForegroundColor Gray
  }
  exit 0
}

if (-not (Test-Path $stateDir)) {
  New-Item -ItemType Directory -Path $stateDir -Force | Out-Null
}

# 检查目标端口是否已监听
$existingConn = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
if ($existingConn) {
  Write-Host ("[exp:" + $Port + "] 端口 " + $Port + " 已在监听 (PID=" + $existingConn.OwningProcess + ")：http://127.0.0.1:" + $Port + "/ag") -ForegroundColor Green
  exit 0
}

# 读取登录凭据（不回显密码）
$proxyUser = $env:DSH_PROXY_USER
$proxyPass = $env:DSH_PROXY_PASSWORD
if ((-not $proxyUser -or -not $proxyPass) -and (Test-Path $cfgFile)) {
  $cfg = Get-Content $cfgFile -Raw -Encoding UTF8 | ConvertFrom-Json
  if (-not $proxyUser -and $cfg.proxy_user) { $proxyUser = [string]$cfg.proxy_user }
  if (-not $proxyPass -and $cfg.proxy_password) { $proxyPass = [string]$cfg.proxy_password }
}
if (-not $proxyUser) { $proxyUser = 'dsh' }
if (-not $proxyPass) {
  Write-Error "缺少代理密码：请在 config.json 配置 proxy_password 或设置 DSH_PROXY_PASSWORD"
  exit 1
}

$env:DSH_PROXY_PORT = [string]$Port
$env:DSH_PROXY_HOST = '127.0.0.1'
$env:DSH_PROXY_USER = $proxyUser
$env:DSH_PROXY_PASSWORD = $proxyPass
$env:DSH_PROXY_TARGET = 'http://127.0.0.1:3080'
$env:DSH_PROXY_EXPERIMENT_MODE = '1'
$env:DSH_PROXY_DISABLE_AUTOMATION = '1'
$env:DSH_PROXY_HIDDEN_DESKTOP = '1'
$env:DSH_PROXY_STATE_DIR = $stateDir
$env:DSH_PROXY_EXPERIMENT_LABEL = ("Multi-Harness 实验服 :" + $Port)

$stdoutLog = Join-Path $stateDir 'stdout.log'
$stderrLog = Join-Path $stateDir 'stderr.log'
$serverJs  = Join-Path $rootDir 'proxy\server.js'

if ($Foreground) {
  Set-Location (Join-Path $rootDir 'proxy')
  & node $serverJs
  exit $LASTEXITCODE
}

$proc = Start-Process -FilePath 'node' `
  -ArgumentList @($serverJs) `
  -WorkingDirectory (Join-Path $rootDir 'proxy') `
  -RedirectStandardOutput $stdoutLog `
  -RedirectStandardError $stderrLog `
  -WindowStyle Hidden `
  -PassThru

Set-Content -Path $pidFile -Value ([string]$proc.Id) -Encoding ASCII

$ready = $false
for ($i = 0; $i -lt 30; $i++) {
  Start-Sleep -Milliseconds 250
  $c = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($c) { $ready = $true; break }
}

if (-not $ready) {
  Write-Host ("[exp:" + $Port + "] 启动超时，请查看日志：" + $stderrLog) -ForegroundColor Red
  exit 1
}

Write-Host ("[exp:" + $Port + "] Multi-Harness 实验服已就绪 (PID=" + $proc.Id + ")") -ForegroundColor Green
Write-Host ("  Web AG 地址：http://127.0.0.1:" + $Port + "/ag") -ForegroundColor Cyan
Write-Host ("  隔离状态目录：" + $stateDir) -ForegroundColor Gray
Write-Host ("  停止命令：powershell -ExecutionPolicy Bypass -File .\start_exp_3201.ps1 -Stop") -ForegroundColor Gray
