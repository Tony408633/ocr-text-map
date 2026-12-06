param(
    [int]$Port = 8900,
    [switch]$NoBrowser
)

# 一键重启隧道：先清理上次残留的纸伴 / cloudflared 进程，再启动新隧道。
# 旧的 python 服务进程会一直跑旧代码，导致手机打开还是原版，必须先清掉。

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot

Write-Host "1/2 清理旧的纸伴与隧道进程…" -ForegroundColor Cyan
Get-CimInstance Win32_Process | Where-Object {
    $_.Name -eq "cloudflared.exe" -or ($_.CommandLine -and $_.CommandLine -match "paperpal (serve|tunnel|phone)")
} | ForEach-Object {
    try {
        Stop-Process -Id $_.ProcessId -Force -ErrorAction Stop
        Write-Host ("    已结束 " + $_.ProcessId)
    } catch {
        # 忽略无权限/已退出
    }
}
Start-Sleep -Seconds 2

Write-Host "2/2 启动新隧道…" -ForegroundColor Cyan
$script = Join-Path $root "后端\start-tunnel.ps1"
if (-not (Test-Path -LiteralPath $script)) {
    throw "找不到后端\start-tunnel.ps1"
}
$arguments = @("-Port", $Port)
if ($NoBrowser) { $arguments += "-NoBrowser" }
& powershell -NoProfile -ExecutionPolicy Bypass -File $script @arguments
