# Serves this folder at http://localhost:8124
# Run with:  powershell -ExecutionPolicy Bypass -File serve.ps1
# Stop with: Ctrl+C
#
# Port 8124 so it can run alongside Cense on 8123.
#
# UNLIKE CENSE, THIS ONE MATTERS. Songs, tasks and budgets all work fine from
# a double-clicked index.html, but linking your music folder does not: the
# browser API behind it (showDirectoryPicker) is only handed out on a secure
# origin, and a file:// page is not one. http://localhost counts as secure,
# so run this whenever you want the app to see your audio.

param([int]$Port = 8124)

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, $Port)
$listener.Start()

Write-Host ""
Write-Host "  Remix is running at http://localhost:$Port/" -ForegroundColor Green
Write-Host "  Press Ctrl+C to stop."
Write-Host ""

$types = @{
  '.html'        = 'text/html; charset=utf-8'
  '.css'         = 'text/css; charset=utf-8'
  '.js'          = 'text/javascript; charset=utf-8'
  '.json'        = 'application/json; charset=utf-8'
  '.ico'         = 'image/x-icon'
  '.svg'         = 'image/svg+xml'
  '.png'         = 'image/png'
  # Browsers will not offer to install the app if the manifest and icons come
  # back as octet-stream, so these two matter more than they look.
  '.webmanifest' = 'application/manifest+json; charset=utf-8'
}

try {
  while ($true) {
   # One connection must never take the server down with it. A browser that
   # hangs up mid-request -- which headless Chromium does constantly, and which
   # every prefetch and favicon probe can do -- used to throw straight past the
   # accept loop into the finally block and stop the server silently.
   try {
    $client = $listener.AcceptTcpClient()
    $stream = $client.GetStream()
    $reader = [System.IO.StreamReader]::new($stream)

    $requestLine = $reader.ReadLine()
    if (-not $requestLine) { $client.Close(); continue }

    $path = ($requestLine -split ' ')[1]
    $path = ($path -split '\?')[0]
    if ($path -eq '/' -or $path -eq '') { $path = '/index.html' }
    $path = [System.Uri]::UnescapeDataString($path)

    # Resolve inside $root only -- refuse anything that escapes it.
    $full = Join-Path $root ($path.TrimStart('/') -replace '/', '\')
    $resolved = $null
    try { $resolved = (Resolve-Path -LiteralPath $full -ErrorAction Stop).Path } catch {}

    if ($resolved -and $resolved.StartsWith($root, [StringComparison]::OrdinalIgnoreCase) -and (Test-Path -LiteralPath $resolved -PathType Leaf)) {
      $bytes = [System.IO.File]::ReadAllBytes($resolved)
      $ext = [System.IO.Path]::GetExtension($resolved).ToLower()
      $ctype = $types[$ext]
      if (-not $ctype) { $ctype = 'application/octet-stream' }
      $header = "HTTP/1.1 200 OK`r`nContent-Type: $ctype`r`nContent-Length: $($bytes.Length)`r`nCache-Control: no-store`r`nConnection: close`r`n`r`n"
      Write-Host "  200  $path"
    } else {
      $bytes = [System.Text.Encoding]::UTF8.GetBytes('Not found')
      $header = "HTTP/1.1 404 Not Found`r`nContent-Type: text/plain`r`nContent-Length: $($bytes.Length)`r`nConnection: close`r`n`r`n"
      Write-Host "  404  $path" -ForegroundColor DarkYellow
    }

    $headerBytes = [System.Text.Encoding]::ASCII.GetBytes($header)
    $stream.Write($headerBytes, 0, $headerBytes.Length)
    $stream.Write($bytes, 0, $bytes.Length)
    $stream.Flush()
    $client.Close()
   } catch {
    Write-Host "  dropped a connection: $($_.Exception.Message)" -ForegroundColor DarkGray
    try { if ($client) { $client.Close() } } catch {}
   }
  }
} finally {
  $listener.Stop()
  Write-Host "Stopped."
}
