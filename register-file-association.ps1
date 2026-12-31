# 注册 .imgcmp 工程文件与 LumenDiff.exe 的 Windows 文件关联（无需管理员权限）
$ErrorActionPreference = "Stop"

$ProjectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$PackagedExe = Join-Path $ProjectRoot "release\win-unpacked\LumenDiff.exe"
$PortableExe = Join-Path $ProjectRoot "LumenDiff.exe"
$IconPath = Join-Path $ProjectRoot "build\icon.ico"

if (Test-Path $PackagedExe) {
    $TargetExe = $PackagedExe
    $Command = "`"$TargetExe`" `"%1`""
} elseif (Test-Path $PortableExe) {
    $TargetExe = $PortableExe
    $Command = "`"$TargetExe`" `"%1`""
} else {
    Write-Error "未找到 LumenDiff.exe，请先运行 npm run pack:exe 或 npm run dist。"
    exit 1
}

$ProgId = "LumenDiff.Project.1"
$IconValue = if (Test-Path $IconPath) { "`"$IconPath`"" } else { "`"$TargetExe`",0" }

reg.exe add "HKCU\Software\Classes\.imgcmp" /ve /d $ProgId /f | Out-Null
reg.exe add "HKCU\Software\Classes\$ProgId" /ve /d "LumenDiff 图像比对工程文件" /f | Out-Null
reg.exe add "HKCU\Software\Classes\$ProgId\DefaultIcon" /ve /d $IconValue /f | Out-Null
reg.exe add "HKCU\Software\Classes\$ProgId\shell\open\command" /ve /d $Command /f | Out-Null

Write-Host "已成功关联 .imgcmp 文件到 $TargetExe！现在可直接双击 .imgcmp 工程文件打开。" -ForegroundColor Green
