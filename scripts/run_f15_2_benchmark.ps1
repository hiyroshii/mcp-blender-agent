$ErrorActionPreference = "Stop"
$blender = "C:\Program Files\Blender Foundation\Blender 5.3\blender.exe"
$script = Join-Path $PSScriptRoot "f15_2_render_benchmark.py"
$outDir = Join-Path $env:TEMP "f15-2-benchmark"
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
$results = [System.Collections.Generic.List[object]]::new()

$engines = if ($env:F15_2_ENGINES) { $env:F15_2_ENGINES.Split(",") } else { @("EEVEE", "CYCLES_CPU", "CYCLES_HIP") }
foreach ($engine in $engines) {
    foreach ($resolution in @("640x360", "768x1024", "1344x1792")) {
        $output = Join-Path $outDir "$engine-$resolution.png"
        $stdout = Join-Path $outDir "stdout.txt"
        $stderr = Join-Path $outDir "stderr.txt"
        $arguments = @("--background", "--factory-startup", "--python", $script, "--", "--engine", $engine, "--resolution", $resolution, "--output", $output)
        $process = Start-Process -FilePath $blender -ArgumentList $arguments -PassThru -WindowStyle Hidden -RedirectStandardOutput $stdout -RedirectStandardError $stderr
        $peakWorkingSet = 0L
        $timer = [Diagnostics.Stopwatch]::StartNew()
        while (-not $process.HasExited -and $timer.Elapsed.TotalSeconds -lt 180) {
            try {
                $process.Refresh()
                $peakWorkingSet = [Math]::Max($peakWorkingSet, $process.WorkingSet64)
            } catch {}
            Start-Sleep -Milliseconds 250
        }
        if (-not $process.HasExited) {
            Stop-Process -Id $process.Id -Force
            $results.Add([pscustomobject]@{engine=$engine;resolution=$resolution;status="timeout";seconds=[Math]::Round($timer.Elapsed.TotalSeconds,2);peakRamBytes=$peakWorkingSet;detail="180 second process timeout"})
            continue
        }
        $process.WaitForExit()
        $outputText = Get-Content -LiteralPath $stdout -Raw -ErrorAction SilentlyContinue
        $jsonLine = @($outputText -split "`r?`n" | Where-Object { $_.TrimStart().StartsWith("{") } | Select-Object -Last 1)
        $entry = if ($jsonLine.Count -and $jsonLine[0]) { try { $jsonLine[0] | ConvertFrom-Json } catch { $null } } else { $null }
        if ($entry) {
            $results.Add([pscustomobject]@{engine=$engine;resolution=$resolution;status=$entry.status;seconds=$entry.seconds;peakRamBytes=$peakWorkingSet;quality=$entry.quality;hipDevices=$entry.hipDevices;detail=$null})
        } else {
            $results.Add([pscustomobject]@{engine=$engine;resolution=$resolution;status="process_failed";seconds=[Math]::Round($timer.Elapsed.TotalSeconds,2);peakRamBytes=$peakWorkingSet;detail=(Get-Content -LiteralPath $stderr -Tail 8 -ErrorAction SilentlyContinue) -join " | "})
        }
    }
}
$results | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $outDir "results.json") -Encoding utf8
$results | Format-Table -AutoSize
