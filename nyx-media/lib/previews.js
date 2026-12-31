// Previews of the saved images. The host cannot read a file outside the workspace, so one constant PowerShell script
// reads a batch, scales it down and answers raw bytes. Paths travel in environment variables: they are data only.
//
// - A thumbnail is a small JPEG (PNG only where the picture really has transparency), so a gallery costs kilobytes.
// - Thumbnails are kept in the plugin's own data folder: opening the panel again needs no PowerShell at all.
// - "full" is the picture for the detail view and the app's image viewer, and is never kept on disk.
// - A video gives the picture Windows shows for it. A gallery at rest must not draw videos: each one, also paused, keeps
//   one of the few connections the host has, and with about ten on screen the one that was pressed never loads.
// - A GIF or a WebP is one still picture in the gallery and goes as it is, with its animation, to the detail view.
//   Windows' own decoder reads them: GDI+ cannot open a WebP, and shows the last picture of a GIF. Where it has none
//   for WebP the file goes as it is.
//
// Every picture in the output is framed as "<index> <length> <width> <height>\n<bytes>", with the size of the original
// (0 when it was not decoded); length -1 asks for another run, because the
// batch already carries enough bytes for the plugin's memory.
const SCRIPT = `
$ErrorActionPreference = 'Stop'
[void][Reflection.Assembly]::LoadWithPartialName('System.Drawing')
$stdout = [Console]::OpenStandardOutput()
$script:sent = 0
$max = [double]$env:NYX_MAX
function Send-Frame($index, $length, $bytes, $width = 0, $height = 0) {
  $head = [Text.Encoding]::ASCII.GetBytes(('{0} {1} {2} {3}' -f $index, $length, $width, $height) + [char]10)
  $stdout.Write($head, 0, $head.Length)
  if ($null -ne $bytes) { $stdout.Write($bytes, 0, $bytes.Length); $script:sent += $bytes.Length }
}
function Test-Alpha($bitmap) {
  if (([int]$bitmap.PixelFormat -band [int][Drawing.Imaging.PixelFormat]::Alpha) -eq 0) { return $false }
  for ($y = 0; $y -lt 24; $y++) {
    for ($x = 0; $x -lt 24; $x++) {
      $px = [int](($bitmap.Width - 1) * $x / 23); $py = [int](($bitmap.Height - 1) * $y / 23)
      if ($bitmap.GetPixel($px, $py).A -lt 250) { return $true }
    }
  }
  return $false
}
function Get-Still($path) {
  Add-Type -AssemblyName PresentationCore, WindowsBase
  $file = [IO.File]::OpenRead($path)
  try {
    $frame = [Windows.Media.Imaging.BitmapFrame]::Create($file, 'PreservePixelFormat', 'OnLoad')
    if ([long]$frame.PixelWidth * $frame.PixelHeight -gt 120000000) { throw 'too large' }
    $flat = [Windows.Media.Imaging.FormatConvertedBitmap]::new($frame, [Windows.Media.PixelFormats]::Bgra32, $null, 0)
    $bitmap = [Drawing.Bitmap]::new($flat.PixelWidth, $flat.PixelHeight, [Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $area = [Drawing.Rectangle]::new(0, 0, $bitmap.Width, $bitmap.Height)
    $data = $bitmap.LockBits($area, 'WriteOnly', $bitmap.PixelFormat)
    try { $flat.CopyPixels([Windows.Int32Rect]::Empty, $data.Scan0, $data.Stride * $data.Height, $data.Stride) } finally { $bitmap.UnlockBits($data) }
    return $bitmap
  } finally { $file.Dispose() }
}
function Get-Poster($path) {
  if (!('NyxShell' -as [type])) {
    Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System; using System.Drawing; using System.Runtime.InteropServices;
[ComImport, Guid("bcc18b79-ba16-442f-80c4-8a59c30c463b"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface INyxFactory { [PreserveSig] int GetImage(long size, int flags, out IntPtr bitmap); }
public static class NyxShell {
  [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
  static extern void SHCreateItemFromParsingName(string path, IntPtr context, [MarshalAs(UnmanagedType.LPStruct)] Guid id, [MarshalAs(UnmanagedType.Interface)] out INyxFactory item);
  [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr handle);
  public static Bitmap Poster(string path, int side) {
    INyxFactory item; IntPtr handle;
    SHCreateItemFromParsingName(path, IntPtr.Zero, typeof(INyxFactory).GUID, out item);
    // 8: only a real picture of the video, never the icon of its file type.
    int code = item.GetImage(((long)side << 32) | (uint)side, 8, out handle);
    if (code != 0) Marshal.ThrowExceptionForHR(code);
    try { return Image.FromHbitmap(handle); } finally { DeleteObject(handle); }
  }
}
'@
  }
  return [NyxShell]::Poster($path, 1024)
}
function Send-Preview($path, $index) {
  $f = [IO.FileInfo]::new($path)
  if (!$f.Exists) { return }
  $kind = $f.Extension.Substring(1).ToLowerInvariant()
  $video = $kind -in 'mp4','webm','mov','m4v'
  if (!$video -and $f.Length -gt 64MB) { return }
  $read = $null
  if ($kind -in 'webp','gif' -and ($max -lt 2048 -or $f.Length -gt 8MB)) { try { $read = Get-Still $f.FullName } catch { } }
  if (($kind -eq 'webp' -and $null -eq $read) -or ($kind -eq 'gif' -and $max -ge 2048 -and $f.Length -le 8MB)) {
    if ($f.Length -gt 8MB) { return }
    if ($script:sent -gt 0 -and $script:sent + $f.Length -gt 8MB) { Send-Frame $index -1 $null; return }
    $bytes = [IO.File]::ReadAllBytes($f.FullName)
    Send-Frame $index $bytes.Length $bytes
    return
  }
  if ($script:sent -gt 8MB) { if ($null -ne $read) { $read.Dispose() }; Send-Frame $index -1 $null; return }
  $inputStream = $source = $target = $graphics = $outputStream = $null
  try {
    if ($null -ne $read) { $source = $read } elseif ($video) { $source = Get-Poster $f.FullName } else {
      $inputStream = [IO.File]::OpenRead($f.FullName)
      $source = [Drawing.Image]::FromStream($inputStream, $false, $false)
    }
    if ([long]$source.Width * $source.Height -gt 120000000) { return }
    if ($source.PropertyIdList -contains 274) {
      $orientation = $source.GetPropertyItem(274).Value[0]
      if ($orientation -in 2..8) { $source.RotateFlip(@(0,0,4,2,6,5,1,7,3)[$orientation]) }
    }
    $scale = [Math]::Min(1.0, $max / [Math]::Max($source.Width, $source.Height))
    $w = [Math]::Max(1, [int]($source.Width * $scale))
    $h = [Math]::Max(1, [int]($source.Height * $scale))
    $target = [Drawing.Bitmap]::new($w, $h)
    $graphics = [Drawing.Graphics]::FromImage($target)
    $graphics.InterpolationMode = 'HighQualityBicubic'
    $graphics.PixelOffsetMode = 'HighQuality'
    # Without this the scaler blends the border with nothing, and every picture looks slightly transparent there.
    $edges = [Drawing.Imaging.ImageAttributes]::new()
    $edges.SetWrapMode([Drawing.Drawing2D.WrapMode]::TileFlipXY)
    $area = [Drawing.Rectangle]::new(0, 0, $w, $h)
    $graphics.DrawImage($source, $area, 0, 0, $source.Width, $source.Height, [Drawing.GraphicsUnit]::Pixel, $edges)
    $edges.Dispose()
    $outputStream = [IO.MemoryStream]::new()
    if (Test-Alpha $target) {
      $target.Save($outputStream, [Drawing.Imaging.ImageFormat]::Png)
    } else {
      $codec = [Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
      $settings = [Drawing.Imaging.EncoderParameters]::new(1)
      $settings.Param[0] = [Drawing.Imaging.EncoderParameter]::new([Drawing.Imaging.Encoder]::Quality, [long]$env:NYX_QUALITY)
      $target.Save($outputStream, $codec, $settings)
    }
    $bytes = $outputStream.ToArray()
    Send-Frame $index $bytes.Length $bytes $source.Width $source.Height
  } finally {
    foreach ($resource in $graphics,$target,$source,$inputStream,$outputStream) {
      if ($null -ne $resource) { $resource.Dispose() }
    }
  }
}
for ($i = 0; $i -lt [int]$env:NYX_COUNT; $i++) {
  try { Send-Preview ([Environment]::GetEnvironmentVariable("NYX_IMAGE_$i")) $i } catch { continue }
}
$stdout.Flush()
`;

// The longest side and the JPEG quality of each size.
const SIZES = {
  thumb: { max: 640, quality: 84, batch: 6 },
  full: { max: 2048, quality: 92, batch: 1 },
};
// Kept thumbnails read at once, and how many readers there are.
const LOOK_BATCH = 12;
const LOOKERS = 2;
const CACHE_DIR = "thumbs";
// A plugin may keep 64 MiB in all.
const CACHE_BYTES = 48 * 1024 * 1024;
const CACHE_INDEX = "thumbs.json";
// One that is not in the index is taken for an old one of the usual size.
const USUAL_BYTES = 60 * 1024;
const KEPT_MAX = 1536 * 1024;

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

// The frames of one run: index -> { bytes, width, height }, or "again" for a picture that did not fit in it. A frame whose bytes
// were cut short is left out.
function parseFrames(bytes, count) {
  const out = [];
  if (!bytes || typeof bytes.length !== "number") {
    return out;
  }
  let at = 0;
  while (at < bytes.length) {
    let head = "";
    while (at < bytes.length && bytes[at] !== 10 && head.length < 40) {
      head += String.fromCharCode(bytes[at]);
      at += 1;
    }
    at += 1;
    const match = /^(\d{1,2}) (-1|\d{1,9}) (\d{1,6}) (\d{1,6})$/.exec(head);
    if (!match || Number(match[1]) >= count) {
      break;
    }
    const length = Number(match[2]);
    if (length === -1) {
      out[Number(match[1])] = "again";
      continue;
    }
    if (length === 0 || at + length > bytes.length) {
      break;
    }
    out[Number(match[1])] = { bytes: bytes.slice(at, at + length), width: Number(match[3]), height: Number(match[4]) };
    at += length;
  }
  return out;
}

// A stable file name for a path (two FNV-1a runs): the cache is private, so it only has to avoid accidents.
function cacheName(path) {
  // The mark at the end leaves behind the whole GIF and WebP files kept before 0.22.
  const text = String(path || "").replace(/\\/g, "/").toLowerCase().replace(/\.(gif|webp)$/, ".$1#still");
  let a = 0x811c9dc5;
  let b = 0x1b873593;
  for (let i = 0; i < text.length; i += 1) {
    a = Math.imul(a ^ text.charCodeAt(i), 0x01000193) >>> 0;
    b = Math.imul(b ^ text.charCodeAt(text.length - 1 - i), 0x01000193) >>> 0;
  }
  return CACHE_DIR + "/" + a.toString(16).padStart(8, "0") + b.toString(16).padStart(8, "0");
}

// request(path, done, size): done(bytes | null, moreInBatch, { width, height } of the original when known) once the
// picture was read. `app` (optional) is the host's
// App service, for the thumbnails kept on disk.
function create(tasks, service, disposed, app) {
  const queues = { thumb: [], full: [] };
  const workers = { thumb: 0, full: 0 };
  const looking = [];
  let asked = 0;
  let lookers = 0;
  const cached = Boolean(app && typeof app.ReadDataBytesAsync === "function" && typeof app.WriteDataFileAsync === "function");

  // What is kept on disk: name -> [bytes, when it was last wanted]. Written down a while after it changed.
  let index = {};
  let opened = false;
  let indexed = false;
  async function openIndex() {
    if (opened) return index;
    opened = true;
    let read = {};
    try {
      const bytes = await app.ReadDataBytesAsync(CACHE_INDEX);
      let text = "";
      for (let i = 0; bytes && i < bytes.length; i += 4096) text += String.fromCharCode.apply(null, bytes.slice(i, i + 4096));
      read = text ? JSON.parse(text) : {};
    } catch (err) {
      read = {};
    }
    index = Object.assign({}, read, index);
    return index;
  }
  function note(path, bytes) {
    index[cacheName(path).slice(CACHE_DIR.length + 1)] = [bytes, Math.floor(Date.now() / 1000)];
    if (indexed || !tasks) return;
    indexed = true;
    tasks.spawn(async () => {
      await tasks.wait(8);
      indexed = false;
      if (!disposed()) await saveIndex();
    });
  }
  async function saveIndex() {
    await openIndex();
    try {
      await app.WriteDataFileAsync(CACHE_INDEX, JSON.stringify(index));
    } catch (err) {
      // Only the order in which thumbnails are dropped is lost.
    }
  }

  async function fromCache(path) {
    if (!cached) {
      return null;
    }
    try {
      const bytes = await app.ReadDataBytesAsync(cacheName(path));
      return bytes && bytes.length > 0 ? bytes : null;
    } catch (err) {
      return null;
    }
  }

  async function keep(path, bytes) {
    if (!cached || bytes.length > KEPT_MAX) {
      return;
    }
    try {
      await app.WriteDataFileAsync(cacheName(path), bytes);
      note(path, bytes.length);
    } catch (err) {
      // Without the copy the next start reads the file again.
    }
  }

  async function read(batch, size) {
    const env = { NYX_COUNT: String(batch.length), NYX_MAX: String(SIZES[size].max), NYX_QUALITY: String(SIZES[size].quality) };
    batch.forEach((item, index) => { env["NYX_IMAGE_" + index] = item.path; });
    const output = await service.RunAsync({
      program: "powershell.exe",
      args: ["-NoProfile", "-NonInteractive", "-EncodedCommand", SCRIPT_ENCODED],
      env,
      encoding: "bytes",
      timeout: 30,
    });
    return parseFrames(output && output.stdoutBytes, batch.length);
  }

  async function drain(size) {
    const queue = queues[size];
    try {
      // Collect requests from the same synchronous render before starting PowerShell.
      await tasks.wait(0.01);
      while (queue.length && !disposed()) {
        // The newest first: after a long scroll, what is on screen is what was asked for last.
        queue.sort((a, b) => a.n - b.n);
        const batch = queue.splice(Math.max(0, queue.length - SIZES[size].batch));
        let results = [];
        try {
          results = await read(batch, size);
        } catch (err) {
          // Settle this batch as unreadable, then continue with the next.
        }
        if (disposed()) return;
        const settled = [];
        batch.forEach((item, i) => {
          if (results[i] === "again") queue.push(item);
          else settled.push({ item: item, bytes: results[i] ? results[i].bytes : null, size: results[i] });
        });
        settled.forEach((entry, i) => entry.item.done(entry.bytes, i < settled.length - 1, entry.size));
        if (size === "thumb") {
          for (const entry of settled) if (entry.bytes) tasks.spawn(() => keep(entry.item.path, entry.bytes));
        }
      }
    } finally {
      workers[size]--;
    }
  }

  function request(path, done, wanted) {
    const size = wanted === "full" ? "full" : "thumb";
    if (!tasks || !service || typeof service.RunAsync !== "function" || !/\.(png|jpe?g|webp|gif|bmp|tiff?|mp4|webm|mov|m4v)$/i.test(path)) {
      done(null);
      return;
    }
    if (size === "thumb" && cached) {
      looking.push({ path, done, n: ++asked });
      if (lookers < LOOKERS) {
        lookers += 1;
        tasks.spawn(look);
      }
      return;
    }
    make({ path, done, n: ++asked }, size);
  }

  // The kept thumbnails, apart from the ones that must be made: neither waits for the other.
  async function look() {
    try {
      await tasks.wait(0.01);
      while (looking.length > 0 && !disposed()) {
        const some = looking.splice(Math.max(0, looking.length - LOOK_BATCH));
        const found = await Promise.all(some.map((item) => fromCache(item.path)));
        if (disposed()) return;
        const hits = [];
        some.forEach((item, i) => {
          if (found[i]) hits.push({ item: item, bytes: found[i] });
          else make(item, "thumb");
        });
        hits.forEach((entry, i) => {
          note(entry.item.path, entry.bytes.length);
          entry.item.done(entry.bytes, i < hits.length - 1);
        });
      }
    } finally {
      lookers -= 1;
    }
  }

  function make(item, size) {
    queues[size].push(item);
    if (workers[size] === 0 || (size === "thumb" && workers[size] === 1 && queues[size].length > SIZES[size].batch)) {
      workers[size]++;
      tasks.spawn(() => drain(size));
    }
  }

  // Forgets the kept thumbnails of files that were deleted or written again.
  request.forget = (paths) => {
    if (!cached || typeof app.DeleteDataFileAsync !== "function" || !tasks) return;
    tasks.spawn(async () => {
      for (const path of paths) {
        try { await app.DeleteDataFileAsync(cacheName(path)); } catch (err) { /* It was not kept. */ }
      }
    });
  };

  // Drops the kept thumbnails nobody has wanted for the longest time, over the limit. One that is needed is made again.
  request.trim = async () => {
    if (!cached || typeof app.ListDataDirAsync !== "function" || typeof app.DeleteDataFileAsync !== "function") return 0;
    let entries = [];
    try { entries = (await app.ListDataDirAsync(CACHE_DIR)) || []; } catch (err) { return 0; }
    const known = await openIndex();
    const all = entries.map((entry) => ({ name: entry.name, at: known[entry.name] || [USUAL_BYTES, 0] })).sort((a, b) => b.at[1] - a.at[1]);
    let sum = 0;
    const extra = all.filter((entry) => (sum += entry.at[0]) > CACHE_BYTES);
    const kept = {};
    for (const entry of all) if (!extra.includes(entry)) kept[entry.name] = entry.at;
    index = kept;
    await saveIndex();
    for (const entry of extra) {
      try { await app.DeleteDataFileAsync(CACHE_DIR + "/" + entry.name); } catch (err) { /* The next start tries again. */ }
    }
    return extra.length;
  };
  return request;
}

module.exports = { create, parseFrames, cacheName, encodedCommand };
