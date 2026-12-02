# metis-win-ocr.ps1: Métis's on-device screen reader for Windows (src/main/features/screen-ocr/win-ocr.ts).
#
# It wraps the OCR engine built into Windows 10 and 11 (Windows.Media.Ocr): no model ships with Métis, nothing is
# downloaded and nothing leaves the device. The recognizer follows the user's Windows languages (the first one
# Windows has an OCR pack for), so a French Windows reads French accents natively.
#
# Launch contract: the pinned System32 Windows PowerShell 5.1, -NoProfile -NonInteractive -File <this script>, no
# arguments. It stays running and answers one request line with one reply line, in order:
#   in : <id>`t<base64 PNG or JPEG>
#   out: {"id":<id>,"ok":true,"lang":"en-US","width":W,"height":H,"ms":M,"lines":[{"text":"...","x":X,"y":Y,"w":W,"h":H}]}
#   out: {"id":<id>,"ok":false,"error":"<code or message>"}
# Line boxes are in image pixels with a top-left origin. Stdin closing ends the script. Nothing is written to disk
# and no screen text is ever logged.
# This process sets its PriorityClass to BelowNormal before WinRT loads. That choice is not written to stdout.

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2
try { (Get-Process -Id $PID).PriorityClass = 'BelowNormal' } catch { }

# Current process only, before Add-Type, so the WinRT cold start is already BelowNormal.
# BelowNormal needs no elevation. A refusal leaves the default class and writes nothing.
try {
  $currentProcess = [System.Diagnostics.Process]::GetCurrentProcess()
  $currentProcess.PriorityClass = [System.Diagnostics.ProcessPriorityClass]::BelowNormal
} catch {
  # Leave the default class. The read loop still writes one JSON line per request.
}

$utf8 = New-Object System.Text.UTF8Encoding $false
[Console]::OutputEncoding = $utf8
$out = [Console]::Out
$stdin = [Console]::In

# The longest request accepted: a 4K PNG screenshot is well under this.
$MaxRequestChars = 40MB

function Write-Reply([string]$json) {
  $out.WriteLine($json)
  $out.Flush()
}

function Json([string]$s) {
  '"' + [System.Web.HttpUtility]::JavaScriptStringEncode($s) + '"'
}

function Fail-Reply([string]$id, [string]$message) {
  Write-Reply ('{"id":' + $id + ',"ok":false,"error":' + (Json $message) + '}')
}

try {
  Add-Type -AssemblyName System.Web
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
  $null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics, ContentType = WindowsRuntime]
  $null = [Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime]
  $null = [Windows.Storage.Streams.DataWriter, Windows.Storage.Streams, ContentType = WindowsRuntime]
  $startupError = $null
} catch {
  $startupError = 'startup: ' + $_.Exception.Message
}

$engine = $null
$lang = ''
if ($null -eq $startupError) {
  try {
    $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
    if ($null -eq $engine) {
      $available = [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages
      if ($available.Count -gt 0) { $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($available[0]) }
    }
    if ($null -ne $engine) { $lang = $engine.RecognizerLanguage.LanguageTag }
  } catch {
    $startupError = 'startup: ' + $_.Exception.Message
  }
}

# WinRT async calls are awaited through .NET's AsTask, one closed generic per result type (cached).
$asTaskOpen = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
  $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
} | Select-Object -First 1
$asTaskClosed = @{}
function Await($operation, [Type]$resultType) {
  $method = $asTaskClosed[$resultType]
  if ($null -eq $method) {
    $method = $asTaskOpen.MakeGenericMethod($resultType)
    $asTaskClosed[$resultType] = $method
  }
  $task = $method.Invoke($null, @($operation))
  $null = $task.Wait(-1)
  $task.Result
}

function Read-Screen([string]$id, [byte[]]$image) {
  $watch = [System.Diagnostics.Stopwatch]::StartNew()
  $stream = New-Object Windows.Storage.Streams.InMemoryRandomAccessStream
  try {
    $writer = New-Object Windows.Storage.Streams.DataWriter $stream
    $writer.WriteBytes($image)
    $null = Await ($writer.StoreAsync()) ([UInt32])
    $null = $writer.DetachStream()
    $writer.Dispose()
    $stream.Seek(0)
    $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    try {
      $max = [Windows.Media.Ocr.OcrEngine]::MaxImageDimension
      if ($bitmap.PixelWidth -gt $max -or $bitmap.PixelHeight -gt $max) { return (Fail-Reply $id 'image-too-large') }
      $result = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
      $sb = New-Object System.Text.StringBuilder
      $null = $sb.Append('{"id":').Append($id).Append(',"ok":true,"lang":').Append((Json $lang))
      $null = $sb.Append(',"width":').Append($bitmap.PixelWidth).Append(',"height":').Append($bitmap.PixelHeight)
      $null = $sb.Append(',"lines":[')
      $first = $true
      foreach ($line in $result.Lines) {
        $x0 = [double]::MaxValue; $y0 = [double]::MaxValue; $x1 = 0.0; $y1 = 0.0
        foreach ($word in $line.Words) {
          $r = $word.BoundingRect
          if ($r.X -lt $x0) { $x0 = $r.X }
          if ($r.Y -lt $y0) { $y0 = $r.Y }
          if ($r.X + $r.Width -gt $x1) { $x1 = $r.X + $r.Width }
          if ($r.Y + $r.Height -gt $y1) { $y1 = $r.Y + $r.Height }
        }
        if ($x0 -eq [double]::MaxValue) { continue }
        if (-not $first) { $null = $sb.Append(',') }
        $first = $false
        $null = $sb.Append('{"text":').Append((Json $line.Text))
        $null = $sb.Append(',"x":').Append([int][Math]::Floor($x0)).Append(',"y":').Append([int][Math]::Floor($y0))
        $null = $sb.Append(',"w":').Append([int][Math]::Ceiling($x1 - $x0)).Append(',"h":').Append([int][Math]::Ceiling($y1 - $y0))
        $null = $sb.Append('}')
      }
      $null = $sb.Append('],"ms":').Append([int]$watch.ElapsedMilliseconds).Append('}')
      Write-Reply $sb.ToString()
    } finally {
      $bitmap.Dispose()
    }
  } finally {
    $stream.Dispose()
  }
}

while ($true) {
  $request = $stdin.ReadLine()
  if ($null -eq $request) { break }
  if ($request.Length -eq 0) { continue }
  $tab = $request.IndexOf("`t")
  $id = if ($tab -gt 0) { $request.Substring(0, $tab) } else { '' }
  # Every request line gets exactly one reply line, so the caller never waits on a line that is not coming.
  if ($id -notmatch '^\d{1,15}$') { Fail-Reply '-1' 'bad-request'; continue }
  if ($request.Length -gt $MaxRequestChars) { Fail-Reply $id 'request-too-large'; continue }
  if ($null -ne $startupError) { Fail-Reply $id $startupError; continue }
  if ($null -eq $engine) { Fail-Reply $id 'no-ocr-language'; continue }
  try {
    $bytes = [Convert]::FromBase64String($request.Substring($tab + 1))
    Read-Screen $id $bytes
  } catch {
    Fail-Reply $id ('ocr: ' + $_.Exception.GetType().Name)
  }
}
