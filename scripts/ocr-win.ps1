# OCR one image with Windows.Media.Ocr (Windows 10/11 built-in, no extra install).
# ASCII only on purpose: PowerShell 5.1 mis-reads UTF-8 (no BOM) files that contain non-ASCII comments.
# Reads the image bytes with .NET and feeds an in-memory stream: StorageFile.GetFileFromPathAsync
# is denied to non-packaged hosts (e.g. Electron), so we must avoid it.
#
# Usage: powershell -NoProfile -Sta -ExecutionPolicy Bypass -File ocr-win.ps1 -Path <png>
# Output: {"ok":true,"lang":"zh-Hans-CN","lines":[...]}  (single line JSON)
param(
  [Parameter(Mandatory = $true)][string]$Path
)

$ErrorActionPreference = 'Stop'

if (-not (Test-Path -LiteralPath $Path)) {
  Write-Output '{"ok":false,"error":"file not found"}'
  exit 0
}

try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime | Out-Null

  $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
      $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
    })[0]
  $asTaskAction = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
      $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction'
    })[0]

  function Await($op, $type) {
    $task = $asTaskGeneric.MakeGenericMethod($type).Invoke($null, @($op))
    $task.Wait(-1) | Out-Null
    return $task.Result
  }

  $null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics, ContentType = WindowsRuntime]
  $null = [Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Storage, ContentType = WindowsRuntime]
  $null = [Windows.Storage.Streams.DataWriter, Windows.Storage, ContentType = WindowsRuntime]
  $null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
  $null = [Windows.Globalization.Language, Windows.Globalization, ContentType = WindowsRuntime]

  $bytes = [System.IO.File]::ReadAllBytes($Path)
  $stream = New-Object Windows.Storage.Streams.InMemoryRandomAccessStream
  $writer = New-Object Windows.Storage.Streams.DataWriter($stream)
  $writer.WriteBytes($bytes)
  $stored = Await ($writer.StoreAsync()) ([uint32])
  $null = $writer.DetachStream()
  $null = $stream.Seek(0)

  $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
  $bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])

  $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
  if (-not $engine) {
    $lang = New-Object Windows.Globalization.Language('zh-Hans-CN')
    $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($lang)
  }
  if (-not $engine) {
    Write-Output '{"ok":false,"error":"no ocr engine"}'
    exit 0
  }

  $result = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
  $lines = @()
  foreach ($line in $result.Lines) { $lines += $line.Text }

  $payload = [pscustomobject]@{ ok = $true; lang = $engine.RecognizerLanguage.LanguageTag; lines = $lines }
  Write-Output ($payload | ConvertTo-Json -Compress -Depth 4)
}
catch {
  $msg = $_.Exception.Message
  $inner = ''
  try {
    if ($_.Exception.InnerException) { $inner = $_.Exception.InnerException.Message }
  } catch { }
  $payload = [pscustomobject]@{ ok = $false; error = $msg; inner = $inner }
  Write-Output ($payload | ConvertTo-Json -Compress -Depth 3)
}