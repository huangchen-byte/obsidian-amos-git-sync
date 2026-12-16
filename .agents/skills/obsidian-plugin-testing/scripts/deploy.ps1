# 通用 Obsidian 插件部署脚本（Windows 原生）
# 流程：manifest 参数发现 -> build（有才跑）-> npm test（有才跑，失败即停）-> 产物一致性警告 -> 复制三件套（绝不覆盖 data.json）-> 可选重启
# 用法: deploy.ps1 -Repo <源码仓> [-Dest <插件目录>] [-Vault <vault>] [-SkipTest] [-Restart]
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)] [string]$Repo,
    [string]$Dest,
    [string]$Vault = $(if ($env:OBSIDIAN_VAULT) { $env:OBSIDIAN_VAULT } else { "D:/Sync/AmosNote" }),
    [switch]$SkipTest,
    [switch]$Restart
)

$ErrorActionPreference = "Stop"

# 1. 参数发现：manifest.json 是所有 OB 插件的标准入口
$manifestPath = Join-Path $Repo "manifest.json"
if (-not (Test-Path $manifestPath)) { throw "未找到 $manifestPath —— 请确认源码仓路径" }
$manifest = Get-Content $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
$id = $manifest.id
if (-not $Dest) { $Dest = Join-Path $Vault ".obsidian/plugins/$id" }
Write-Host "== 插件: $($manifest.name) v$($manifest.version) (id=$id)"
Write-Host "== 目标: $Dest"

# 插件目录不存在则创建（首次部署场景）
if (-not (Test-Path $Dest)) {
    New-Item -ItemType Directory -Path $Dest -Force | Out-Null
    Write-Host "== 插件目录不存在，已创建: $Dest"
}

# 2. 读取 package.json 判断有哪些脚本可跑（无 package.json 时自动跳过）
$pkgPath = Join-Path $Repo "package.json"
$hasBuild = $false
$hasTest = $false
if (Test-Path $pkgPath) {
    $pkg = Get-Content $pkgPath -Raw -Encoding UTF8 | ConvertFrom-Json
    $hasBuild = [bool]($pkg.scripts -and $pkg.scripts.build)
    $hasTest = [bool]($pkg.scripts -and $pkg.scripts.test)
}

Push-Location $Repo
try {
    # 3. build：有 build script 才跑
    if ($hasBuild) {
        Write-Host "== npm run build"
        npm run build
        if ($LASTEXITCODE -ne 0) { throw "build 失败" }
    }
    else {
        Write-Host "== 无 build script，跳过（产物应为仓库根目录现有文件）"
    }

    # 4. 沙箱单测：有 test script 且未跳过才跑；失败即停，不部署坏产物
    if ($hasTest -and -not $SkipTest) {
        Write-Host "== npm test"
        npm test
        if ($LASTEXITCODE -ne 0) { throw "单测失败，停止部署" }
    }
    elseif ($hasTest -and $SkipTest) {
        Write-Host "== 跳过单测（-SkipTest）"
    }
    else {
        Write-Host "== 无 test script，跳过"
    }

    # 5. 产物一致性：git 仓库才查，只警告不阻塞（本地开发中未提交属正常；规避 PS 5.1 把 stderr 警告升级为终止异常）
    if (Test-Path (Join-Path $Repo ".git")) {
        $prevEap = $ErrorActionPreference
        $ErrorActionPreference = "Continue"
        try {
            git diff --exit-code --quiet -- main.js styles.css 2>$null
            $gitExit = $LASTEXITCODE
        }
        finally { $ErrorActionPreference = $prevEap }
        if ($gitExit -ne 0) {
            Write-Warning "main.js / styles.css 未提交或与源码不同步（本地开发中可忽略）"
        }
    }

    # 6. 复制三件套：main.js / manifest.json 必须存在，styles.css 可选，绝不覆盖 data.json
    foreach ($f in @("main.js", "manifest.json", "styles.css")) {
        $src = Join-Path $Repo $f
        if (-not (Test-Path $src)) {
            if ($f -eq "styles.css") { Write-Warning "源缺 styles.css，跳过该文件"; continue }
            throw "源缺 $f —— 不是有效的插件产物"
        }
        Copy-Item $src (Join-Path $Dest $f) -Force
    }
    Write-Host "== 已部署三件套到 $Dest （data.json 未动）"

    # 7. 可选重启 + 轮询存活检查（用无双引号 JS 规避 PS 5.1 引号剥离，并允许 Chromium 锁文件 stderr 日志）
    if ($Restart) {
        Push-Location $Vault
        $prevEap = $ErrorActionPreference
        $ErrorActionPreference = "Continue"
        try {
            Write-Host "== obsidian restart"
            obsidian restart 2>$null
            Start-Sleep -Seconds 2
            $alive = $false
            for ($i = 0; $i -lt 15; $i++) {
                $res = (obsidian eval code='(() => !!window.app)()' 2>$null) -join "`n"
                if ($res -match 'true') {
                    Write-Output $res.Trim()
                    $alive = $true
                    break
                }
                Start-Sleep -Seconds 1
            }
            if (-not $alive) {
                Write-Warning "obsidian restart 后 15 秒内未检测到 alive=true"
            }
        }
        finally {
            $ErrorActionPreference = $prevEap
            Pop-Location
        }
    }
}
finally { Pop-Location }
