# Generates Remix's app icons.
#
# There is no image tooling on this machine -- no Node, no Python, no
# ImageMagick -- so the icons are drawn with the .NET graphics stack that
# ships with Windows. Run it once; the PNGs are committed alongside the app.
#
#   powershell -ExecutionPolicy Bypass -File make-icons.ps1

Add-Type -AssemblyName System.Drawing

$root = Split-Path -Parent $MyInvocation.MyCommand.Path

# The brand gradient, matching --series-5 -> --series-6 in styles.css.
$from = [System.Drawing.Color]::FromArgb(255, 74, 58, 167)
$to   = [System.Drawing.Color]::FromArgb(255, 227, 73, 72)

function New-RoundedPath([int]$size, [single]$radius) {
  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = $radius * 2
  $path.AddArc(0, 0, $d, $d, 180, 90)
  $path.AddArc($size - $d, 0, $d, $d, 270, 90)
  $path.AddArc($size - $d, $size - $d, $d, $d, 0, 90)
  $path.AddArc(0, $size - $d, $d, $d, 90, 90)
  $path.CloseFigure()
  return $path
}

function New-Icon([int]$size, [string]$file, [bool]$maskable) {
  $bmp = New-Object System.Drawing.Bitmap($size, $size)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'
  $g.TextRenderingHint = 'AntiAliasGridFit'
  $g.InterpolationMode = 'HighQualityBicubic'

  $rect = New-Object System.Drawing.Rectangle(0, 0, $size, $size)
  $brush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    $rect, $from, $to, [System.Drawing.Drawing2D.LinearGradientMode]::ForwardDiagonal)

  if ($maskable) {
    # A maskable icon gets cropped to whatever shape the platform wants, so the
    # background has to bleed to every edge and the glyph has to stay inside the
    # middle 80%.
    $g.FillRectangle($brush, $rect)
    $glyphScale = 0.46
  } else {
    $path = New-RoundedPath $size ($size * 0.22)
    $g.FillPath($brush, $path)
    $path.Dispose()
    $glyphScale = 0.62
  }

  # A beamed quaver pair, drawn rather than typeset -- font glyph coverage for
  # U+266B is not something to bet an app icon on.
  $s = $size * $glyphScale
  $cx = $size / 2.0
  $cy = $size / 2.0
  $white = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::White)
  $pen = New-Object System.Drawing.Pen ([System.Drawing.Color]::White, [single]($s * 0.115))
  $pen.StartCap = 'Round'
  $pen.EndCap = 'Round'
  $pen.LineJoin = 'Round'

  $left   = $cx - $s * 0.36
  $right  = $cx + $s * 0.30
  $top    = $cy - $s * 0.44
  $bottom = $cy + $s * 0.26
  $headR  = $s * 0.185

  # The two stems.
  $g.DrawLine($pen, [single]$left,  [single]$bottom, [single]$left,  [single]$top)
  $g.DrawLine($pen, [single]$right, [single]($bottom - $s * 0.09), [single]$right, [single]($top - $s * 0.08))
  # The beam joining them.
  $beam = New-Object System.Drawing.Pen ([System.Drawing.Color]::White, [single]($s * 0.20))
  $beam.StartCap = 'Round'
  $beam.EndCap = 'Round'
  $g.DrawLine($beam, [single]$left, [single]($top + $s * 0.04), [single]$right, [single]($top - $s * 0.04))
  $beam.Dispose()

  # The two note heads, tilted the way a real one sits. Written out twice
  # rather than looped over a nested array -- PowerShell 5.1 parses
  # @(@(a,b), @(c,d-e)) as arithmetic on an array and throws.
  $headY1 = $bottom
  $headY2 = $bottom - $s * 0.09

  $st = $g.Save()
  $g.TranslateTransform([single]$left, [single]$headY1)
  $g.RotateTransform(-20)
  $g.FillEllipse($white, [single](-$headR * 1.25), [single](-$headR * 0.85),
                         [single]($headR * 2.5), [single]($headR * 1.7))
  $g.Restore($st)

  $st = $g.Save()
  $g.TranslateTransform([single]$right, [single]$headY2)
  $g.RotateTransform(-20)
  $g.FillEllipse($white, [single](-$headR * 1.25), [single](-$headR * 0.85),
                         [single]($headR * 2.5), [single]($headR * 1.7))
  $g.Restore($st)

  $pen.Dispose(); $white.Dispose(); $brush.Dispose()

  $out = Join-Path $root $file
  $bmp.Save($out, [System.Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose(); $bmp.Dispose()
  Write-Host ("  wrote {0}  ({1}x{1})" -f $file, $size)
}

Write-Host ""
New-Icon 32  'favicon-32.png'        $false
New-Icon 180 'icon-180.png'          $false
New-Icon 192 'icon-192.png'          $false
New-Icon 512 'icon-512.png'          $false
New-Icon 512 'icon-512-maskable.png' $true
Write-Host ""
Write-Host "  Done." -ForegroundColor Green
