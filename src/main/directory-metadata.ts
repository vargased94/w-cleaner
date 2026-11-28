import { spawn } from 'node:child_process'
import path from 'node:path'
import { createInterface } from 'node:readline'

export type DirectoryEntry = {
  name: string
  directory: boolean
  size: number
  allocated: number
  modifiedAt: number
  reparse: boolean
  fileId?: string
}

// FileIdExtdDirectoryInfo returns FILE_ID_EXTD_DIR_INFO records in batches.
const worker = String.raw`
  $ErrorActionPreference = 'Stop'
  Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

public static class DirectoryMetadata
{
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, ExactSpelling = true)]
    private static extern SafeFileHandle CreateFileW(string path, uint access, uint share,
        IntPtr security, uint creation, uint flags, IntPtr template);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetFileInformationByHandleEx(SafeFileHandle handle,
        int kind, [Out] byte[] data, uint length);

    private const int BufferSize = 64 * 1024;
    private const int HeaderSize = 88;
    private const int NoMoreFiles = 18;
    private const int DirectoryFlag = 0x10;
    private const int ReparseFlag = 0x400;

    private static void List(string directory, byte[] data, TextWriter output)
    {
        const uint backupSemantics = 0x02000000;
        const uint openReparsePoint = 0x00200000;
        using (var handle = CreateFileW(directory, 1, 7, IntPtr.Zero, 3,
            backupSemantics | openReparsePoint, IntPtr.Zero))
        {
            if (handle.IsInvalid) throw new IOException();
            int kind = 20; // FileIdExtdDirectoryRestartInfo
            for (;;)
            {
                if (!GetFileInformationByHandleEx(handle, kind, data, BufferSize))
                {
                    if (Marshal.GetLastWin32Error() == NoMoreFiles) return;
                    throw new IOException();
                }
                kind = 19; // FileIdExtdDirectoryInfo
                for (int offset = 0; ; )
                {
                    if (offset < 0 || offset > BufferSize - HeaderSize) throw new IOException();
                    int next = BitConverter.ToInt32(data, offset);
                    int attributes = BitConverter.ToInt32(data, offset + 56);
                    int nameBytes = BitConverter.ToInt32(data, offset + 60);
                    if (nameBytes <= 0 || (nameBytes % 2) != 0 || nameBytes > BufferSize - offset - HeaderSize
                        || (next != 0 && next < HeaderSize + nameBytes)) throw new IOException();
                    bool isDirectory = (attributes & DirectoryFlag) != 0;
                    bool isReparse = (attributes & ReparseFlag) != 0;
                    if (!isDirectory || !isReparse)
                    {
                        string name = Encoding.Unicode.GetString(data, offset + HeaderSize, nameBytes);
                        if (name != "." && name != "..")
                        {
                            ulong first = BitConverter.ToUInt64(data, offset + 72);
                            ulong second = BitConverter.ToUInt64(data, offset + 80);
                            string id = second == 0 ? first.ToString("x") : second.ToString("x") + first.ToString("x16");
                            output.WriteLine(string.Join("\t", new string[] {
                                isDirectory ? "d" : isReparse ? "r" : "f",
                                BitConverter.ToInt64(data, offset + 40).ToString(),
                                BitConverter.ToInt64(data, offset + 48).ToString(),
                                BitConverter.ToInt64(data, offset + 24).ToString(),
                                id,
                                Convert.ToBase64String(Encoding.Unicode.GetBytes(name))
                            }));
                        }
                    }
                    if (next == 0) break;
                    offset += next;
                }
            }
        }
    }

    public static void Run()
    {
        var data = new byte[BufferSize];
        using (var output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false), 16384))
        {
            for (string request; (request = Console.ReadLine()) != null; )
            {
                try
                {
                    List(Encoding.Unicode.GetString(Convert.FromBase64String(request)), data, output);
                    output.WriteLine("ok");
                }
                catch (Exception) { output.WriteLine("fallback"); }
                output.Flush();
            }
        }
    }
}
'@
  [DirectoryMetadata]::Run()
`

function decodeEntry(line: string): DirectoryEntry | undefined {
  const [kind, length, allocation, lastWrite, fileId, encodedName] = line.split('\t')
  if ((kind !== 'd' && kind !== 'f' && kind !== 'r') || !encodedName || !fileId) return
  const name = Buffer.from(encodedName, 'base64').toString('utf16le')
  if (!name || /[\\/\0]/.test(name) || name === '.' || name === '..') return
  const size = Number(length)
  if (!Number.isSafeInteger(size) || size < 0 || !/^\d+$/.test(lastWrite)) return
  const modifiedAt = Number((BigInt(lastWrite) - 116_444_736_000_000_000n) / 10_000n)
  return {
    name, directory: kind === 'd', size, allocated: Number(allocation), modifiedAt,
    reparse: kind === 'r', fileId: fileId === '0' ? undefined : fileId
  }
}

export function openDirectoryReader(): {
  read(directory: string): Promise<DirectoryEntry[] | undefined>
  close(): void
} {
  const windows = process.env.SystemRoot
  if (process.platform !== 'win32' || !windows || !path.isAbsolute(windows)) {
    return { read: async () => undefined, close() {} }
  }

  const executable = path.join(windows, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const child = spawn(executable, [
    '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(worker, 'utf16le').toString('base64')
  ], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
  let closed = false
  const waiting: ((entries?: DirectoryEntry[]) => void)[] = []
  let entries: DirectoryEntry[] = []
  let invalidOutput = false

  function close() {
    if (closed) return
    closed = true
    for (const finish of waiting.splice(0)) finish()
    lines.close()
    child.stdin.destroy()
    child.kill()
  }

  child.on('error', close)
  child.on('exit', close)
  child.stdin.on('error', close)
  child.stdout.on('error', close)
  lines.on('line', (line) => {
    if (!waiting.length) return
    if (line === 'ok' || line === 'fallback') {
      waiting.shift()?.(line === 'ok' && !invalidOutput ? entries : undefined)
      entries = []
      invalidOutput = false
    } else {
      const entry = decodeEntry(line)
      if (entry) entries.push(entry)
      else invalidOutput = true
    }
  })

  return {
    read(directory) {
      if (closed) return Promise.resolve(undefined)
      return new Promise((resolve) => {
        const timer = setTimeout(close, 10_000)
        waiting.push((result) => {
          clearTimeout(timer)
          resolve(result)
        })
        child.stdin.write(Buffer.from(path.toNamespacedPath(directory), 'utf16le').toString('base64') + '\n')
      })
    },
    close
  }
}
