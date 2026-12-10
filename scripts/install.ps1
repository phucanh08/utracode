# Cai UtraCode tu release tren Windows: irm .../install.ps1 | iex
# Giu tep chi gom ky tu ASCII: release asset khong khai bao charset, Windows PowerShell 5.1 doc no
# theo ISO-8859-1 nen tieng Viet co dau se vo.
& {
  $ErrorActionPreference = 'Stop'
  $min = [version]'0.19.0'
  $base = Join-Path $env:LOCALAPPDATA 'PaseoPlugins'
  $dir = Join-Path $base 'v0.3.0'

  # Goi paseo va gom stdout+stderr thanh chuoi. EAP Continue: PowerShell 5.1 nem loi khi
  # chuyen huong stderr cua lenh native luc EAP la Stop.
  function Invoke-PaseoCapture {
    $ErrorActionPreference = 'Continue'
    $text = & paseo @args 2>&1 | Out-String
    [pscustomobject]@{ Code = $LASTEXITCODE; Text = $text }
  }

  $cmd = Get-Command paseo -ErrorAction SilentlyContinue
  if (-not $cmd) { throw "Can cai Paseo >= $min (khong thay lenh paseo trong PATH)." }

  # Mot CLI cu (vd. @getpaseo/cli cai bang npm) co the dung truoc CLI cua app trong PATH.
  $ver = Invoke-PaseoCapture --version
  $m = [regex]::Match($ver.Text, '\d+\.\d+\.\d+')
  if (-not $m.Success -or [version]$m.Value -lt $min) {
    throw ("Lenh paseo o '$($cmd.Source)' la ban '$($ver.Text.Trim())', UtraCode can Paseo >= $min. " +
      "Cap nhat app Paseo; neu day la CLI cu cai bang npm thi go no (npm uninstall -g @getpaseo/cli) " +
      "hoac dua CLI cua app len truoc trong PATH, roi chay lai lenh cai.")
  }

  $ls = Invoke-PaseoCapture plugin ls utracode --json
  if ($ls.Text -match 'DAEMON_NOT_RUNNING') {
    throw 'Paseo daemon chua chay. Mo app Paseo (hoac chay: paseo daemon start), roi chay lai lenh cai.'
  }
  # Da co plugin utracode: ban do script nay cai (nam duoi $base) thi go de cai lai; ban khac (vd. cai tu repo) thi dung.
  if ($ls.Code -eq 0) {
    $pm = [regex]::Match($ls.Text, '"path":\s*"((?:[^"\\]|\\.)*)"')
    $path = if ($pm.Success) { ConvertFrom-Json ('"' + $pm.Groups[1].Value + '"') } else { '' }
    $full = if ($path) { [IO.Path]::GetFullPath($path) } else { '' }
    if ($full -and $full.StartsWith($base + '\', [StringComparison]::OrdinalIgnoreCase)) {
      $rm = Invoke-PaseoCapture plugin remove utracode
      if ($rm.Code -ne 0) { throw "Khong go duoc ban utracode cu: $($rm.Text.Trim())" }
    } else {
      $from = if ($path) { $path } else { 'nguon khac' }
      throw "Plugin utracode da duoc cai tu $from, khong phai ban release. Go bang 'paseo plugin remove utracode' roi chay lai lenh cai."
    }
  }

  $zip = Join-Path $env:TEMP ('utracode-' + [guid]::NewGuid() + '.zip')
  try {
    Invoke-WebRequest -UseBasicParsing 'https://github.com/phucanh08/utracode/releases/download/v0.3.0/utracode.zip' -OutFile $zip
    $old = Join-Path $dir 'utracode'
    if (Test-Path -LiteralPath $old) { Remove-Item -LiteralPath $old -Recurse -Force }
    Expand-Archive -LiteralPath $zip -DestinationPath $dir -Force
    paseo plugin install (Join-Path $dir 'utracode')
    if ($LASTEXITCODE -ne 0) { throw "paseo plugin install loi (exit $LASTEXITCODE)." }
  } finally {
    # Khong dung Remove-Item: tren PowerShell 7.7 no nem Win32Exception "Access is denied" (terminating,
    # bo qua -ErrorAction) du tep van bi xoa, che mat loi that. Xoa khong duoc thi bo qua.
    try { [IO.File]::Delete($zip) } catch { }
  }
}
