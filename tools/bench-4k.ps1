<#
.SYNOPSIS
    Validates VFR / mixed-FPS / rotated-portrait timelines end-to-end and
    benchmarks 16-clip 4K30 chunked exports across Fast, Balanced, and High quality presets.

.DESCRIPTION
    Uses the bundled FFmpeg / FFprobe sidecars in src-tauri\binaries\ and the
    Rust `export_args --chunks` planner so the exact filtergraphs and flags used
    by Home Video Editor are exercised against real media.

    All generated media and scratch chunks live under -WorkDir and are removed
    automatically when the script finishes (unless -KeepTemp is passed).

.EXAMPLE
    .\tools\bench-4k.ps1
    .\tools\bench-4k.ps1 -WorkDir "D:\tmp\hve-bench" -SkipValidation
#>

param(
    [string]$WorkDir = "",
    [string]$CargoTargetDir = $env:CARGO_TARGET_DIR,
    [int]$ClipCount = 16,
    [double]$ClipSeconds = 5.0,
    [switch]$SkipValidation,
    [switch]$SkipBenchmark,
    [switch]$KeepTemp
)

$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
$binDir   = Join-Path $repoRoot 'src-tauri\binaries'
$ffmpeg   = Join-Path $binDir 'ffmpeg-x86_64-pc-windows-msvc.exe'
$ffprobe  = Join-Path $binDir 'ffprobe-x86_64-pc-windows-msvc.exe'

if (-not (Test-Path $ffmpeg) -or -not (Test-Path $ffprobe)) {
    throw "Bundled ffmpeg/ffprobe not found in $binDir. Run .\tools\fetch-ffmpeg.ps1 first."
}

if (-not $WorkDir) {
    $WorkDir = Join-Path $repoRoot ("src-tauri\target\tmp-bench-4k-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
}
New-Item -ItemType Directory -Force -Path $WorkDir | Out-Null

# Locate export_args binary (build once so benchmark timings exclude Cargo compile time).
$manifest = Join-Path $repoRoot 'src-tauri\Cargo.toml'
$targetRoot = if ($CargoTargetDir) { $CargoTargetDir } else { Join-Path $repoRoot 'src-tauri\target' }
$exportArgsBin = Join-Path $targetRoot 'debug\examples\export_args.exe'

Write-Host "=== Environment ==="
$ffVer = (& $ffmpeg -hide_banner -version | Select-Object -First 1)
Write-Host "FFmpeg: $ffVer"
$gpuName = "CPU (no NVIDIA GPU detected)"
try {
    $smi = & nvidia-smi --query-gpu=name,driver_version --format=csv,noheader 2>$null
    if ($LASTEXITCODE -eq 0 -and $smi) { $gpuName = ($smi | Select-Object -First 1).Trim() }
} catch {}
Write-Host "GPU:    $gpuName"
Write-Host "Work:   $WorkDir"
Write-Host ""

# Check whether h264_nvenc actually opens on this machine.
& $ffmpeg -hide_banner -v error -f lavfi -i "testsrc2=size=256x256:rate=30:duration=0.1" -c:v h264_nvenc -f null - 2>$null
$hasNvenc = ($LASTEXITCODE -eq 0)
Write-Host "NVENC h264 available: $hasNvenc"

if (-not (Test-Path $exportArgsBin)) {
    Write-Host "Building example export_args..."
    $vcvars = "C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Auxiliary\Build\vcvars64.bat"
    if ($CargoTargetDir) { $env:CARGO_TARGET_DIR = $CargoTargetDir }
    if (Test-Path $vcvars) {
        cmd /c "`"$vcvars`" && cargo build --example export_args --manifest-path `"$manifest`""
    } else {
        & cargo build --example export_args --manifest-path $manifest
    }
    if ($LASTEXITCODE -ne 0) { throw "Failed to build export_args example." }
}

function Probe-Json([string]$path) {
    $raw = & $ffprobe -hide_banner -v error -print_format json -show_format -show_streams $path
    if ($LASTEXITCODE -ne 0) { throw "ffprobe failed on $path" }
    return ($raw -join "`n") | ConvertFrom-Json
}

function Invoke-ProcessArgs([string]$exe, [string[]]$argList) {
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $exe
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.CreateNoWindow = $true
    # Properly quote args for Windows CreateProcess
    $quoted = $argList | ForEach-Object {
        if ($_ -match '[\s"]') { '"' + ($_ -replace '"', '\"') + '"' } else { $_ }
    }
    $psi.Arguments = ($quoted -join ' ')
    $p = New-Object System.Diagnostics.Process
    $p.StartInfo = $psi
    [void]$p.Start()
    return $p
}

function Invoke-ChunkedExport([string]$projectJsonPath, [string]$outMp4, [string]$chunkDir, [string]$preset, [int]$concurrency) {
    if (Test-Path $chunkDir) { Remove-Item -Recurse -Force $chunkDir }
    New-Item -ItemType Directory -Force -Path $chunkDir | Out-Null
    if (Test-Path $outMp4) { Remove-Item -Force $outMp4 }

    $planArgs = @($projectJsonPath, $outMp4, "--chunks", $chunkDir, "--preset", $preset)
    if (-not $hasNvenc) { $planArgs += "--cpu" }
    $chunkCountText = & $exportArgsBin @planArgs
    if ($LASTEXITCODE -ne 0) { throw "export_args failed for preset $preset" }
    $chunkCount = [int](($chunkCountText | Select-Object -Last 1).Trim())

    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $peakBytes = [int64]0

    # Launch chunk jobs up to $concurrency in parallel, matching src-tauri/src/ffmpeg/export.rs.
    $pending = New-Object System.Collections.Queue
    for ($i = 0; $i -lt $chunkCount; $i++) {
        $pending.Enqueue((Join-Path $chunkDir ("chunk{0:D5}.args" -f $i)))
    }
    $running = New-Object System.Collections.ArrayList

    while ($pending.Count -gt 0 -or $running.Count -gt 0) {
        while ($running.Count -lt $concurrency -and $pending.Count -gt 0) {
            $argsFile = $pending.Dequeue()
            $argLines = Get-Content -Path $argsFile | Where-Object { $_ -ne $null }
            $proc = Invoke-ProcessArgs $ffmpeg $argLines
            # Drain stdout/stderr asynchronously so buffers never deadlock.
            $stdoutTask = $proc.StandardOutput.ReadToEndAsync()
            $stderrTask = $proc.StandardError.ReadToEndAsync()
            [void]$running.Add(@{ Proc = $proc; Out = $stdoutTask; Err = $stderrTask; File = $argsFile })
        }

        $activeBytes = [int64]0
        $stillRunning = New-Object System.Collections.ArrayList
        foreach ($item in $running) {
            $p = $item.Proc
            if ($p.HasExited) {
                $p.WaitForExit()
                if ($p.ExitCode -ne 0) {
                    $errText = $item.Err.GetAwaiter().GetResult()
                    throw "Chunk $($item.File) failed with exit code $($p.ExitCode):`n$errText"
                }
                $p.Dispose()
            } else {
                try {
                    $p.Refresh()
                    $activeBytes += $p.WorkingSet64
                } catch {}
                [void]$stillRunning.Add($item)
            }
        }
        if ($activeBytes -gt $peakBytes) { $peakBytes = $activeBytes }
        $running = $stillRunning
        if ($running.Count -gt 0) { Start-Sleep -Milliseconds 100 }
    }

    # Final concat + music pass
    $concatArgLines = Get-Content -Path (Join-Path $chunkDir "concat.args") | Where-Object { $_ -ne $null }
    $cp = Invoke-ProcessArgs $ffmpeg $concatArgLines
    $cOut = $cp.StandardOutput.ReadToEndAsync()
    $cErr = $cp.StandardError.ReadToEndAsync()
    while (-not $cp.HasExited) {
        try {
            $cp.Refresh()
            if ($cp.WorkingSet64 -gt $peakBytes) { $peakBytes = $cp.WorkingSet64 }
        } catch {}
        Start-Sleep -Milliseconds 100
    }
    $cp.WaitForExit()
    if ($cp.ExitCode -ne 0) {
        $errText = $cErr.GetAwaiter().GetResult()
        throw "Concat pass failed with exit code $($cp.ExitCode):`n$errText"
    }
    $cp.Dispose()
    $sw.Stop()

    $probe = Probe-Json $outMp4
    $vStream = $probe.streams | Where-Object { $_.codec_type -eq 'video' } | Select-Object -First 1
    $aStream = $probe.streams | Where-Object { $_.codec_type -eq 'audio' } | Select-Object -First 1
    $fileBytes = (Get-Item $outMp4).Length

    return [PSCustomObject]@{
        Preset      = $preset
        Concurrency = $concurrency
        Chunks      = $chunkCount
        WallSec     = [math]::Round($sw.Elapsed.TotalSeconds, 2)
        PeakRamGB   = [math]::Round($peakBytes / 1GB, 2)
        SizeMB      = [math]::Round($fileBytes / 1MB, 1)
        DurationSec = [math]::Round([double]$probe.format.duration, 2)
        Width       = [int]$vStream.width
        Height      = [int]$vStream.height
        AvgFps      = $vStream.avg_frame_rate
        HasAudio    = ($null -ne $aStream)
    }
}

try {
    $encArgs = if ($hasNvenc) {
        @("-c:v", "h264_nvenc", "-preset", "p1", "-b:v", "25M", "-pix_fmt", "yuv420p")
    } else {
        @("-c:v", "libx264", "-preset", "ultrafast", "-crf", "24", "-pix_fmt", "yuv420p")
    }

    if (-not $SkipValidation) {
        Write-Host "=== 1. VFR / Mixed-FPS / Rotated-Portrait Validation ==="
        $valDir = Join-Path $WorkDir 'val'
        New-Item -ItemType Directory -Force -Path $valDir | Out-Null

        # 1) Variable frame rate (VFR) clip via irregular PTS + -fps_mode vfr
        $vfrPath = Join-Path $valDir 'clip_vfr.mp4'
        & $ffmpeg -hide_banner -v error -y `
            -f lavfi -i "testsrc2=size=1920x1080:rate=30:duration=4" `
            -f lavfi -i "sine=frequency=440:sample_rate=48000:duration=4" `
            -vf "setpts='if(eq(N,0),0,PTS+if(mod(N,3),0.008/TB,0))'" `
            -fps_mode vfr @encArgs -c:a aac -b:a 192k $vfrPath
        if ($LASTEXITCODE -ne 0) { throw "Failed generating VFR test clip." }

        # 2) 60 fps clip
        $fps60Path = Join-Path $valDir 'clip_60fps.mp4'
        & $ffmpeg -hide_banner -v error -y `
            -f lavfi -i "testsrc2=size=1920x1080:rate=60:duration=4" `
            -f lavfi -i "sine=frequency=523:sample_rate=48000:duration=4" `
            @encArgs -c:a aac -b:a 192k $fps60Path
        if ($LASTEXITCODE -ne 0) { throw "Failed generating 60fps test clip." }

        # 3) 120 fps action-cam clip
        $fps120Path = Join-Path $valDir 'clip_120fps.mp4'
        & $ffmpeg -hide_banner -v error -y `
            -f lavfi -i "testsrc2=size=1920x1080:rate=120:duration=4" `
            -f lavfi -i "sine=frequency=659:sample_rate=48000:duration=4" `
            @encArgs -c:a aac -b:a 192k $fps120Path
        if ($LASTEXITCODE -ne 0) { throw "Failed generating 120fps test clip." }

        # 4) Portrait phone clip with 90-degree display rotation metadata
        $rotPath = Join-Path $valDir 'clip_portrait_rot90.mp4'
        & $ffmpeg -hide_banner -v error -y `
            -f lavfi -i "testsrc2=size=1920x1080:rate=30:duration=4" `
            -f lavfi -i "sine=frequency=784:sample_rate=48000:duration=4" `
            @encArgs -c:a aac -b:a 192k -metadata:s:v:0 rotate=90 $rotPath
        if ($LASTEXITCODE -ne 0) { throw "Failed generating rotated portrait test clip." }

        # Synthetic background music bed
        $musicPath = Join-Path $valDir 'music.mp3'
        & $ffmpeg -hide_banner -v error -y `
            -f lavfi -i "sine=frequency=220:sample_rate=48000:duration=20" `
            -c:a libmp3lame -b:a 192k $musicPath
        if ($LASTEXITCODE -ne 0) { throw "Failed generating synthetic music." }

        $valFiles = @(
            @{ Id = "m_vfr";   Path = $vfrPath;    Name = "clip_vfr.mp4";            Fps = 29.5;  Rot = 0 },
            @{ Id = "m_60";    Path = $fps60Path;  Name = "clip_60fps.mp4";          Fps = 60.0;  Rot = 0 },
            @{ Id = "m_120";   Path = $fps120Path; Name = "clip_120fps.mp4";         Fps = 120.0; Rot = 0 },
            @{ Id = "m_rot90"; Path = $rotPath;    Name = "clip_portrait_rot90.mp4"; Fps = 30.0;  Rot = 90 }
        )

        $valProject = @{
            version = 1
            settings = @{ width = 3840; height = 2160; fps = 30.0 }
            media = @($valFiles | ForEach-Object {
                $p = Probe-Json $_.Path
                $dur = [double]$p.format.duration
                @{
                    id = $_.Id
                    path = $_.Path
                    fileName = $_.Name
                    proxyPath = $null
                    thumbnailPath = $null
                    duration = $dur
                    width = if ($_.Rot -eq 90) { 1080 } else { 1920 }
                    height = if ($_.Rot -eq 90) { 1920 } else { 1080 }
                    fps = $_.Fps
                    hasAudio = $true
                    rotation = $_.Rot
                    videoCodec = "h264"
                    creationTime = $null
                }
            })
            timeline = @($valFiles | ForEach-Object -Begin { $idx = 0 } -Process {
                $idx++
                @{
                    id = "c$idx"
                    mediaId = $_.Id
                    inPoint = 0.0
                    outPoint = 4.0
                    muted = $false
                }
            })
            defaultTransition = @{ kind = "fade"; duration = 1.0; enabled = $true }
            transitionOverrides = @()
            music = @{
                path = $musicPath
                fileName = "music.mp3"
                volume = 0.15
                fadeIn = 1.0
                fadeOut = 1.5
                startOffset = 0.0
                duration = 20.0
                loopToFit = $false
            }
        }

        $valProjPath = Join-Path $valDir 'val.hveproj'
        [System.IO.File]::WriteAllText(
            $valProjPath,
            ($valProject | ConvertTo-Json -Depth 6),
            (New-Object System.Text.UTF8Encoding($false))
        )

        $valOut = Join-Path $valDir 'val_out.mp4'
        $valRes = Invoke-ChunkedExport $valProjPath $valOut (Join-Path $valDir 'chunks') 'balanced' $(if ($hasNvenc) { 2 } else { 1 })

        # Expected duration: 4 * 4.0s - 3 * 1.0s = 13.0s
        $durDiff = [math]::Abs($valRes.DurationSec - 13.0)
        if ($valRes.Width -ne 3840 -or $valRes.Height -ne 2160) {
            throw "Validation failed: expected 3840x2160, got $($valRes.Width)x$($valRes.Height)"
        }
        if (-not $valRes.HasAudio) {
            throw "Validation failed: output is missing audio stream"
        }
        if ($durDiff -gt 0.35) {
            throw "Validation failed: expected ~13.0s duration, got $($valRes.DurationSec)s (diff $durDiff s)"
        }

        Write-Host ("PASS: VFR + 60fps + 120fps + portrait(90deg) + music -> {0}x{1} @ {2} fps, {3}s (expected 13.0s), {4}s wall, {5} GB peak RAM" -f `
            $valRes.Width, $valRes.Height, $valRes.AvgFps, $valRes.DurationSec, $valRes.WallSec, $valRes.PeakRamGB)
        Write-Host ""
    }

    if (-not $SkipBenchmark) {
        $expectedDur = $ClipCount * $ClipSeconds - ($ClipCount - 1) * 1.0
        Write-Host "=== 2. 4K30 Benchmark ($ClipCount clips x ${ClipSeconds}s = ${expectedDur}s output) ==="
        $benchDir = Join-Path $WorkDir 'bench'
        New-Item -ItemType Directory -Force -Path $benchDir | Out-Null

        # Generate 4 distinct 4K30 source masters and copy into $ClipCount distinct clip files
        # so ffmpeg decodes 16 independent 4K files without taking minutes to synthesize test media.
        Write-Host "Generating $ClipCount synthetic 4K30 source clips..."
        $masters = @()
        for ($m = 0; $m -lt 4; $m++) {
            $mPath = Join-Path $benchDir "master_$m.mp4"
            $freq = 330 + $m * 110
            & $ffmpeg -hide_banner -v error -y `
                -f lavfi -i "testsrc2=size=3840x2160:rate=30:duration=$ClipSeconds" `
                -f lavfi -i "sine=frequency=${freq}:sample_rate=48000:duration=$ClipSeconds" `
                @encArgs -c:a aac -b:a 192k $mPath
            if ($LASTEXITCODE -ne 0) { throw "Failed generating 4K master clip $m" }
            $masters += $mPath
        }

        $mediaList = @()
        $timelineList = @()
        for ($i = 0; $i -lt $ClipCount; $i++) {
            $clipPath = Join-Path $benchDir ("clip_{0:D2}.mp4" -f $i)
            Copy-Item -Path $masters[$i % $masters.Count] -Destination $clipPath -Force
            $mid = "m$i"
            $mediaList += @{
                id = $mid
                path = $clipPath
                fileName = ("clip_{0:D2}.mp4" -f $i)
                proxyPath = $null
                thumbnailPath = $null
                duration = $ClipSeconds
                width = 3840
                height = 2160
                fps = 30.0
                hasAudio = $true
                rotation = 0
                videoCodec = "h264"
                creationTime = $null
            }
            $timelineList += @{
                id = "c$i"
                mediaId = $mid
                inPoint = 0.0
                outPoint = $ClipSeconds
                muted = $false
            }
        }

        $benchProj = @{
            version = 1
            settings = @{ width = 3840; height = 2160; fps = 30.0 }
            media = $mediaList
            timeline = $timelineList
            defaultTransition = @{ kind = "fade"; duration = 1.0; enabled = $true }
            transitionOverrides = @()
            music = $null
        }
        $benchProjPath = Join-Path $benchDir 'bench16.hveproj'
        [System.IO.File]::WriteAllText(
            $benchProjPath,
            ($benchProj | ConvertTo-Json -Depth 6),
            (New-Object System.Text.UTF8Encoding($false))
        )

        $runs = if ($hasNvenc) {
            @(
                @{ Preset = 'fast';     Concurrency = 2 },
                @{ Preset = 'balanced'; Concurrency = 2 },
                @{ Preset = 'quality';  Concurrency = 2 },
                @{ Preset = 'balanced'; Concurrency = 1 }
            )
        } else {
            @(
                @{ Preset = 'fast';     Concurrency = 1 },
                @{ Preset = 'balanced'; Concurrency = 1 },
                @{ Preset = 'quality';  Concurrency = 1 }
            )
        }

        $results = @()
        foreach ($r in $runs) {
            Write-Host "Running preset=$($r.Preset) concurrency=$($r.Concurrency)x..."
            $tag = "$($r.Preset)_$($r.Concurrency)x"
            $res = Invoke-ChunkedExport $benchProjPath (Join-Path $benchDir "out_$tag.mp4") (Join-Path $benchDir "chunks_$tag") $r.Preset $r.Concurrency
            $results += $res
            Write-Host ("  -> {0}s wall | {1} GB peak RAM | {2} MB | {3}s output" -f $res.WallSec, $res.PeakRamGB, $res.SizeMB, $res.DurationSec)
        }

        Write-Host ""
        Write-Host "=== Summary Table (Markdown) ==="
        Write-Host "| Preset | Concurrency | Wall clock | Peak RAM | Output size | Speed |"
        Write-Host "|---|---|---|---|---|---|"
        foreach ($r in $results) {
            $speed = [math]::Round($r.DurationSec / [math]::Max(0.01, $r.WallSec), 2)
            Write-Host ("| {0} | {1}x | {2} s | {3} GB | {4} MB | {5}x |" -f $r.Preset, $r.Concurrency, $r.WallSec, $r.PeakRamGB, $r.SizeMB, $speed)
        }
    }
}
finally {
    if (-not $KeepTemp) {
        Remove-Item -Recurse -Force $WorkDir -ErrorAction SilentlyContinue
        Write-Host ""
        Write-Host "Cleaned up temporary workspace: $WorkDir"
    }
}
