// Up to two workers per panel. Paths are data only. Nothing is written to disk.
// Keep GIF animation and WebP intact. For PNG/JPEG only return a derivative if smaller.
// A trailing delimiter distinguishes a complete result from truncated process output.
const SCRIPT = `
$ErrorActionPreference = 'Stop'
[void][Reflection.Assembly]::LoadWithPartialName('System.Drawing')
function Write-Preview($path, $index) {
  $f = [IO.FileInfo]::new($path)
  if (!$f.Exists -or $f.Length -gt 12MB) { return }
  $kind = $f.Extension.Substring(1).ToLowerInvariant()
  if ($kind -eq 'jpg') { $kind = 'jpeg' }
  $bytes = [IO.File]::ReadAllBytes($f.FullName)
  if ($kind -in 'jpeg','png') {
    $inputStream = $source = $target = $graphics = $outputStream = $null
    try {
      $inputStream = [IO.MemoryStream]::new($bytes)
      $source = [Drawing.Image]::FromStream($inputStream, $false, $false)
      if ([long]$source.Width * $source.Height -gt 64000000) { return }
      $scale = 640.0 / [Math]::Max($source.Width, $source.Height)
      if ($scale -lt 1) {
        if ($source.PropertyIdList -contains 274) {
          $orientation = $source.GetPropertyItem(274).Value[0]
          if ($orientation -in 2..8) { $source.RotateFlip(@(0,0,4,2,6,5,1,7,3)[$orientation]) }
        }
        $w = [Math]::Max(1, [int]($source.Width * $scale))
        $h = [Math]::Max(1, [int]($source.Height * $scale))
        $target = [Drawing.Bitmap]::new($w, $h)
        $graphics = [Drawing.Graphics]::FromImage($target)
        $graphics.InterpolationMode = 'HighQualityBilinear'
        $graphics.DrawImage($source, 0, 0, $w, $h)
        $outputStream = [IO.MemoryStream]::new()
        $target.Save($outputStream, [Drawing.Imaging.ImageFormat]::$kind)
        if ($outputStream.Length -lt $bytes.Length) { $bytes = $outputStream.ToArray() }
      }
    } finally {
      foreach ($resource in $graphics,$target,$source,$inputStream,$outputStream) {
        if ($null -ne $resource) { $resource.Dispose() }
      }
    }
  }
  [Console]::WriteLine(('{0}:data:image/{1};base64,{2}!' -f $index,$kind,[Convert]::ToBase64String($bytes)))
}
for ($i = 0; $i -lt [int]$env:NYX_COUNT; $i++) {
  try { Write-Preview ([Environment]::GetEnvironmentVariable("NYX_IMAGE_$i")) $i } catch { continue }
}
`;

// PowerShell must not receive this script via -Command: powershell.exe re-parses its own
// command line, and embedded double quotes truncate the script there. -EncodedCommand
// (UTF-16LE base64) carries no quotes at all, so no quoting layer can mangle it.
function encodedCommand(script) {
  const bytes = new Array(script.length * 2);
  for (let i = 0; i < script.length; i++) {
    const code = script.charCodeAt(i);
    bytes[i * 2] = code & 255;
    bytes[i * 2 + 1] = (code >> 8) & 255;
  }
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const hasB = i + 1 < bytes.length;
    const hasC = i + 2 < bytes.length;
    const b = hasB ? bytes[i + 1] : 0;
    const c = hasC ? bytes[i + 2] : 0;
    out += alphabet[a >> 2] + alphabet[((a & 3) << 4) | (b >> 4)];
    out += hasB ? alphabet[((b & 15) << 2) | (c >> 6)] : "=";
    out += hasC ? alphabet[c & 63] : "=";
  }
  return out;
}
const SCRIPT_ENCODED = encodedCommand(SCRIPT);

function create(tasks, service, disposed) {
  const queue = [];
  let workers = 0;

  async function drain() {
    try {
      // Collect requests from the same synchronous render before starting PowerShell.
      await tasks.wait(0.01);
      while (queue.length && !disposed()) {
        const batch = queue.splice(0, 6);
        const results = [];
        try {
          const env = { NYX_COUNT: String(batch.length) };
          batch.forEach((item, index) => { env["NYX_IMAGE_" + index] = item.path; });
          const output = await service.RunAsync({
            program: "powershell.exe",
            args: ["-NoProfile", "-NonInteractive", "-EncodedCommand", SCRIPT_ENCODED],
            env,
            timeout: 30,
          });
          for (const line of String((output && output.stdout) || "").split(/\r?\n/)) {
            if (!/^[0-5]:data:image\/(png|jpeg|gif|webp);base64,/.test(line) || !line.endsWith("!")) continue;
            results[Number(line[0])] = line.slice(2, -1);
          }
        } catch (err) {
          // Settle this batch as unreadable, then continue with the next.
        }
        if (disposed()) return;
        for (let i = 0; i < batch.length; i++) {
          batch[i].done(results[i] || null, i < batch.length - 1);
        }
      }
    } finally {
      workers--;
    }
  }

  return (path, done) => {
    if (!tasks || !service || typeof service.RunAsync !== "function" || !/\.(png|jpe?g|webp|gif)$/i.test(path)) {
      done(null);
      return;
    }
    queue.push({ path, done });
    if (workers === 0 || (workers === 1 && queue.length > 6)) {
      workers++;
      tasks.spawn(drain);
    }
  };
}

module.exports = { create };
