import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createServer, type Socket } from 'node:net'
import path from 'node:path'
import { promisify } from 'node:util'
import type { WindowsAllocation } from '../shared/storage'

const runFile = promisify(execFile)

function encode(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64')
}

function reportScript(pipe: string, drive: string): string {
  return String.raw`
$ErrorActionPreference = 'Stop'
$env:PSModulePath = Join-Path $PSHOME 'Modules'
$drive = '${drive}'
$metadata = $null
$shadow = $null
try {
  $fsutil = Join-Path ([Environment]::SystemDirectory) 'fsutil.exe'
  $report = & $fsutil volume allocationreport $drive 2>$null
  if ($LASTEXITCODE -eq 0) {
    $files = @{}
    foreach ($line in $report) {
      if ($line -match '^\s*(\$(?:MFTMirr|MFT|LogFile|Volume|AttrDef|Bitmap|Boot|BadClus|Secure|UpCase|ObjId|Quota|Reparse|USNJrnl)(?=\s|:)(?::[^\s]+)?)\s*:.*?\b(0x[0-9a-f]{16})\b[^:]*:\s*([0-9][0-9.,\s]*)(?=\s+\p{L})') {
        $id = $Matches[2]
        $size = [long]($Matches[3] -replace '[^0-9]', '')
        $files[$id] = [Math]::Max($size, [long]$files[$id])
      }
    }
    if ($files.Count -gt 0) { $metadata = [long](($files.Values | Measure-Object -Sum).Sum) }
  }
} catch {}
try {
  $volume = Get-WmiObject -Class Win32_Volume -Filter "DriveLetter = '$drive'"
  if ($null -ne $volume) {
    $shadow = 0L
    foreach ($row in @(Get-WmiObject -Class Win32_ShadowStorage)) {
      if ($null -ne $row -and ([wmi]($row.DiffVolume)).DeviceID -eq $volume.DeviceID) {
        $shadow += [long]$row.AllocatedSpace
      }
    }
  }
} catch { $shadow = $null }

$client = New-Object IO.Pipes.NamedPipeClientStream('.', '${pipe}', [IO.Pipes.PipeDirection]::Out, [IO.Pipes.PipeOptions]::None, [Security.Principal.TokenImpersonationLevel]::Identification)
try {
  $client.Connect(5000)
  $writer = New-Object IO.StreamWriter($client)
  $writer.WriteLine((@{ ntfsMetadata = $metadata; shadowCopies = $shadow } | ConvertTo-Json -Compress))
  $writer.Flush()
} finally {
  $client.Dispose()
}
`
}

function parseReport(text: string): WindowsAllocation {
  const value = JSON.parse(text) as Partial<WindowsAllocation> | null
  if (!value) throw new Error('Windows devolvió un informe vacío.')
  const validAmount = (bytes: unknown): bytes is number | null =>
    bytes === null || (typeof bytes === 'number' && Number.isSafeInteger(bytes) && bytes >= 0)
  if (!validAmount(value.ntfsMetadata) || !validAmount(value.shadowCopies)) {
    throw new Error('Windows devolvió un informe incompleto.')
  }
  return { ntfsMetadata: value.ntfsMetadata, shadowCopies: value.shadowCopies }
}

export function readWindowsAllocation(drive: string): Promise<WindowsAllocation | null> {
  const windows = process.env.SystemRoot
  if (process.platform !== 'win32' || !windows || !path.isAbsolute(windows) || !/^[A-Z]:$/i.test(drive)) {
    return Promise.reject(new Error('La unidad de Windows no está disponible.'))
  }

  const pipe = `limpia-pc-allocation-${randomUUID()}`
  const childScript = encode(reportScript(pipe, drive))
  const launcher = `
    $ErrorActionPreference = 'Stop'
    $exe = Join-Path ([Environment]::SystemDirectory) 'WindowsPowerShell\\v1.0\\powershell.exe'
    try {
      $child = Start-Process -FilePath $exe -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList @('-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand','${childScript}')
      exit $child.ExitCode
    } catch {
      if ($_.Exception.InnerException -is [ComponentModel.Win32Exception] -and $_.Exception.InnerException.NativeErrorCode -eq 1223) { exit 122 }
      exit 1
    }
  `
  const executable = path.join(windows, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')

  return new Promise((resolve, reject) => {
    let connection: Socket | undefined
    let settled = false
    const server = createServer((socket) => {
      if (connection) { socket.destroy(); return }
      connection = socket
      let data = ''
      socket.setEncoding('utf8')
      socket.on('data', (chunk: string) => {
        data += chunk
        if (data.length > 1024) finish(new Error('El informe de Windows excedió el tamaño esperado.'))
      })
      socket.on('error', finish)
      socket.on('end', () => {
        try { finish(undefined, parseReport(data)) }
        catch (error) { finish(error) }
      })
    })
    const timer = setTimeout(() => finish(new Error('Windows no terminó el informe a tiempo.')), 180_000)

    function finish(error?: unknown, report: WindowsAllocation | null = null) {
      if (settled) return
      settled = true
      clearTimeout(timer)
      connection?.destroy()
      server.close()
      if (error) reject(error)
      else resolve(report)
    }

    server.on('error', finish)
    server.listen(`\\\\.\\pipe\\${pipe}`, () => {
      void runFile(executable, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encode(launcher)], {
        windowsHide: true, timeout: 180_000
      }).then(() => {
        // The pipe can still be draining after the Windows process exits.
        if (!connection) finish(new Error('Windows no devolvió el informe.'))
      }, (error: { code?: number }) => {
        if (error.code === 122) finish()
        else finish(new Error('Windows no pudo ejecutar el informe con permisos de administrador.'))
      })
    })
  })
}
