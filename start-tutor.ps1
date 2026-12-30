param(
    [int]$BackendPort = 8000,
    [int]$FrontendPort = 5173,
    [switch]$StartLlama,
    [switch]$NoBrowser
)

$ErrorActionPreference = 'Stop'

function Test-HttpEndpoint {
    param(
        [string]$Url,
        [int]$TimeoutSec = 2
    )
    try {
        $resp = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec $TimeoutSec -ErrorAction Stop
        return ($resp.StatusCode -ge 200 -and $resp.StatusCode -lt 400)
    } catch {
        return $false
    }
}

function Wait-HttpEndpoint {
    param(
        [string]$Name,
        [string]$Url,
        [int]$TimeoutSec = 20,
        [System.Diagnostics.Process]$Process = $null
    )
    $deadline = (Get-Date).AddSeconds($TimeoutSec)
    while ((Get-Date) -lt $deadline) {
        if ($Process -and $Process.HasExited) {
            Write-Warning "$Name exited early with code $($Process.ExitCode)."
            return $false
        }
        if (Test-HttpEndpoint -Url $Url -TimeoutSec 2) {
            return $true
        }
        Start-Sleep -Milliseconds 500
    }
    return $false
}

function Stop-ProcessTree {
    param(
        [string]$Name,
        [System.Diagnostics.Process]$Process
    )
    if ($null -eq $Process) { return }
    try {
        if (-not $Process.HasExited) {
            Write-Host "Stopping $Name (PID $($Process.Id))..."
            & taskkill.exe /PID $Process.Id /T /F 2>&1 | Out-Null
        }
    } catch {
        Write-Warning "Failed to stop $Name (PID $($Process.Id)): $($_.Exception.Message)"
    }
}

$RepoRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$BackendDir = Join-Path $RepoRoot 'backend'
$FrontendDir = Join-Path $RepoRoot 'frontend'
$BackendPython = Join-Path $BackendDir '.venv\Scripts\python.exe'
$FrontendModules = Join-Path $FrontendDir 'node_modules'
$ConfigPath = Join-Path $BackendDir 'config.local.json'
$LogDir = Join-Path $BackendDir 'logs'

if (-not (Test-Path -LiteralPath $BackendPython)) {
    Write-Error "Missing Python 3.12 venv at '$BackendPython'. Create it with: Set-Location backend; py -3.12 -m venv .venv (then install backend deps with CPU-only PyTorch)."
    exit 1
}
if (-not (Test-Path -LiteralPath $FrontendModules)) {
    Write-Error "Missing frontend dependencies at '$FrontendModules'. Run setup first: cd frontend; npm ci"
    exit 1
}

$LlamaUrl = 'http://127.0.0.1:8081'
if (Test-Path -LiteralPath $ConfigPath) {
    try {
        $config = Get-Content -LiteralPath $ConfigPath -Raw | ConvertFrom-Json
        if ($config.PSObject.Properties['llama_server_url'] -and $config.llama_server_url) {
            $LlamaUrl = ([string]$config.llama_server_url).TrimEnd('/')
        }
    } catch {
        Write-Warning "Could not parse '$ConfigPath'; using default llama-server URL ($LlamaUrl)."
    }
}

$LlamaModelsUrl = "$LlamaUrl/v1/models"
$LlamaOnline = Test-HttpEndpoint -Url $LlamaModelsUrl -TimeoutSec 2
if ($LlamaOnline) {
    Write-Host "[llama-server] Online at $LlamaUrl" -ForegroundColor Green
} else {
    Write-Host "[llama-server] Offline at $LlamaUrl (continuing; use -StartLlama or a remote API in Settings)" -ForegroundColor Yellow
}

New-Item -ItemType Directory -Path $LogDir -Force | Out-Null
$BackendOut = Join-Path $LogDir 'backend.out.log'
$BackendErr = Join-Path $LogDir 'backend.err.log'
$FrontendOut = Join-Path $LogDir 'frontend.out.log'
$FrontendErr = Join-Path $LogDir 'frontend.err.log'

$BackendUrl = "http://127.0.0.1:$BackendPort"
$FrontendUrl = "http://localhost:$FrontendPort"
$BackendProc = $null
$FrontendProc = $null

try {
    Write-Host "Starting backend on $BackendUrl ..."
    $BackendArgs = @('-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', "$BackendPort")
    $BackendProc = Start-Process -FilePath $BackendPython -ArgumentList $BackendArgs `
        -WorkingDirectory $BackendDir -WindowStyle Hidden -PassThru `
        -RedirectStandardOutput $BackendOut -RedirectStandardError $BackendErr

    Write-Host "Starting frontend on $FrontendUrl ..."
    $FrontendArgs = "/c npm run dev -- --port $FrontendPort"
    $FrontendProc = Start-Process -FilePath 'cmd.exe' -ArgumentList $FrontendArgs `
        -WorkingDirectory $FrontendDir -WindowStyle Hidden -PassThru `
        -RedirectStandardOutput $FrontendOut -RedirectStandardError $FrontendErr

    if (-not (Wait-HttpEndpoint -Name 'Backend' -Url "$BackendUrl/api/health" -TimeoutSec 20 -Process $BackendProc)) {
        throw "Backend did not become healthy at $BackendUrl/api/health within 20s. Check $BackendErr"
    }
    Write-Host "[backend] Ready at $BackendUrl" -ForegroundColor Green

    if (-not (Wait-HttpEndpoint -Name 'Frontend' -Url $FrontendUrl -TimeoutSec 20 -Process $FrontendProc)) {
        throw "Frontend did not respond at $FrontendUrl within 20s. Check $FrontendErr"
    }
    Write-Host "[frontend] Ready at $FrontendUrl" -ForegroundColor Green

    if ($StartLlama -and -not $LlamaOnline) {
        Write-Host "Requesting backend to start llama-server..."
        try {
            $llamaResp = Invoke-RestMethod -Method Post -Uri "$BackendUrl/api/llama/start" -TimeoutSec 60
            Write-Host "[llama-server] $($llamaResp.state) ($($llamaResp.url))" -ForegroundColor Green
        } catch {
            Write-Warning "Failed to start llama-server via API: $($_.Exception.Message)"
        }
    }

    if (-not $NoBrowser) {
        Start-Process $FrontendUrl | Out-Null
    }

    Write-Host ""
    Write-Host "Logs:"
    Write-Host "  Backend stdout : $BackendOut"
    Write-Host "  Backend stderr : $BackendErr"
    Write-Host "  Frontend stdout: $FrontendOut"
    Write-Host "  Frontend stderr: $FrontendErr"
    Write-Host ""
    Write-Host "Press Ctrl+C to stop backend and frontend" -ForegroundColor Cyan

    while ($true) {
        if ($BackendProc.HasExited) {
            Write-Warning "Backend stopped unexpectedly (exit code $($BackendProc.ExitCode)). Check $BackendErr"
            break
        }
        if ($FrontendProc.HasExited) {
            Write-Warning "Frontend stopped unexpectedly (exit code $($FrontendProc.ExitCode)). Check $FrontendErr"
            break
        }
        Start-Sleep -Milliseconds 500
    }
} finally {
    Stop-ProcessTree -Name 'frontend' -Process $FrontendProc
    Stop-ProcessTree -Name 'backend' -Process $BackendProc
}
