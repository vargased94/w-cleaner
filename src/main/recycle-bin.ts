import { BrowserWindow, dialog, ipcMain } from 'electron'
import { execFile } from 'node:child_process'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import type { RecycleBinContents, RecycleBinItem, RecycleBinProgress } from '../shared/recycle-bin'
import { progressReporter } from './progress'
import { readSnapshot, saveSnapshot } from './snapshot-store'

const runFile = promisify(execFile)
const openBinScript = `
  $shell = New-Object -ComObject Shell.Application
  $bin = $shell.NameSpace(10)
  if ($null -eq $bin) { throw 'Recycle Bin unavailable' }
`

const listScript = openBinScript + `
  function Read-ShellProperty($item, $property) {
    try {
      $value = $item.ExtendedProperty($property)
      if ($null -ne $value -and [string]$value -ne '') { $value }
    } catch {
      # Some shell items do not expose all properties.
    }
  }

  $entries = $bin.Items()
  $total = $entries.Count
  [Console]::WriteLine($total)
  for ($i = 0; $i -lt [Math]::Min($total, 2000); $i++) {
    $item = $entries.Item($i)
    if ($null -eq $item) { continue }
    $isFolder = [bool]$item.IsFolder
    $name = [string]$item.Name
    $extension = Read-ShellProperty $item 'System.FileExtension'
    if (!$isFolder -and $extension -and !$name.EndsWith([string]$extension, [StringComparison]::OrdinalIgnoreCase)) {
      $name += $extension
    }
    $date = Read-ShellProperty $item 'System.Recycle.DateDeleted'
    $size = if (!$isFolder) { Read-ShellProperty $item 'System.Size' }
    $row = @{
      name = $name
      originalLocation = Read-ShellProperty $item 'System.Recycle.DeletedFrom'
      deletedAt = if ($date -is [datetime]) { $date.ToString('o') } else { $null }
      isFolder = $isFolder
      size = $size
    } | ConvertTo-Json -Depth 4 -Compress
    [Console]::WriteLine($row)
  }
`

async function runPowerShell(script: string, timeout = 0, onLine?: (line: string) => void): Promise<string> {
  const windows = process.env.SystemRoot
  if (process.platform !== 'win32' || !windows || !path.isAbsolute(windows)) {
    throw new Error('La Papelera de Windows no está disponible.')
  }
  const executable = path.join(windows, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const command = "$ErrorActionPreference = 'Stop'; [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); " + script
  const processOutput = runFile(executable, [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-Sta', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')
  ], { windowsHide: true, maxBuffer: 16 * 1024 * 1024, timeout })
  const output = processOutput.child.stdout
  if (onLine && output) {
    output.setEncoding('utf8')
    const lines = createInterface({ input: output, crlfDelay: Infinity })
    lines.on('line', onLine)
  }
  const { stdout } = await processOutput
  return stdout.trim()
}

async function listItems(report: (progress: RecycleBinProgress) => void): Promise<RecycleBinContents> {
  let total: number | undefined
  const items: RecycleBinItem[] = []
  let batch: RecycleBinItem[] = []
  let nextUpdate = 0
  await runPowerShell(listScript, 0, (line) => {
    if (total === undefined) {
      if (/^\d+$/.test(line)) {
        total = Number(line)
        report({ total, items: [] })
      }
      return
    }
    try {
      const item = JSON.parse(line) as RecycleBinItem
      items.push(item)
      batch.push(item)
      if (Date.now() >= nextUpdate || batch.length >= 32) {
        report({ total, items: batch })
        nextUpdate = Date.now() + 150
        batch = []
      }
    } catch {
      // An unreadable row does not prevent the rest of the list from loading.
    }
  })
  if (total === undefined) throw new Error('No se pudo consultar la Papelera.')
  return { total, items: items.sort((a, b) => (b.deletedAt ?? '').localeCompare(a.deletedAt ?? '')) }
}

export async function readWindowsStorageExtras(): Promise<{
  recycleBin: number | null
  systemFiles: number
  partial: boolean
}> {
  const output = await runPowerShell(`
    $root = [IO.Path]::GetPathRoot($env:SystemRoot)
    $systemFiles = 0L
    $partial = $false
    foreach ($name in @('pagefile.sys', 'swapfile.sys', 'hiberfil.sys')) {
      try {
        $item = [IO.FileInfo]::new((Join-Path $root $name))
        $length = $item.Length
        if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0) {
          $systemFiles += $length
        }
      } catch {
        if ($_.Exception.InnerException -isnot [IO.FileNotFoundException]) { $partial = $true }
      }
    }
    $recycleBin = $null
    try {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class RecycleBinSize
{
    [StructLayout(LayoutKind.Sequential)]
    private struct BinInfo
    {
        public uint Size;
        public long Bytes;
        public long Items;
    }
    [DllImport("shell32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern int SHQueryRecycleBinW(string root, ref BinInfo info);
    public static long Read(string root)
    {
        var info = new BinInfo();
        info.Size = (uint)Marshal.SizeOf(typeof(BinInfo));
        int result = SHQueryRecycleBinW(root, ref info);
        if (result != 0) throw new InvalidOperationException("Recycle Bin information unavailable.");
        return info.Bytes;
    }
}
'@
      $recycleBin = [RecycleBinSize]::Read($root)
    } catch {
      $partial = $true
    }
    @{ recycleBin = $recycleBin; systemFiles = $systemFiles; partial = $partial } | ConvertTo-Json -Compress
  `, 12_000)
  return JSON.parse(output)
}

async function countItems(): Promise<number> {
  const count = await runPowerShell(openBinScript + '$bin.Items().Count')
  if (!/^\d+$/.test(count)) throw new Error('No se pudo consultar la Papelera.')
  return Number(count)
}

export function registerRecycleBinHandlers(onChanged: () => void): void {
  let emptying = false
  ipcMain.handle('recycle-bin:saved', () => readSnapshot('recycleBin'))
  ipcMain.handle('recycle-bin:list', async (event, id: unknown) => {
    const contents = await listItems(progressReporter<RecycleBinProgress>(event, id))
    await saveSnapshot('recycleBin', contents)
    return contents
  })

  ipcMain.handle('recycle-bin:empty', async (event): Promise<number | null> => {
    const window = BrowserWindow.fromWebContents(event.sender)
    if (!window || event.senderFrame !== event.sender.mainFrame || emptying) return null
    emptying = true

    try {
      const { response } = await dialog.showMessageBox(window, {
        type: 'warning',
        title: 'Vaciar la Papelera',
        message: '¿Vaciar la Papelera de Windows?',
        detail: 'Se eliminarán definitivamente todos los elementos de tu Papelera en las unidades conectadas. Esta acción no se puede deshacer.',
        buttons: ['Cancelar', 'Vaciar Papelera'],
        defaultId: 0,
        cancelId: 0
      })
      if (response !== 1) return null

      if (await countItems() === 0) {
        await saveSnapshot('recycleBin', { total: 0, items: [] })
        return 0
      }
      try {
        await runPowerShell('Microsoft.PowerShell.Management\\Clear-RecycleBin -Force')
      } finally {
        onChanged()
      }
      const remaining = await countItems()
      if (remaining === 0) await saveSnapshot('recycleBin', { total: 0, items: [] })
      return remaining
    } finally {
      emptying = false
    }
  })
}
