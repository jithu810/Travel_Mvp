// Takes one secret from the Windows clipboard and clears it. For terminals where pasting into a hidden question does not work.
import { spawnSync } from 'node:child_process';

const powershell = command => spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-Command', command], { encoding: 'utf8', windowsHide: true });

export function takeFromClipboard() {
  if (process.platform !== 'win32') throw new Error('--clipboard works on Windows only.');
  const result = powershell("$ErrorActionPreference = 'Stop'; [Console]::OutputEncoding = [Text.Encoding]::UTF8; $v = Get-Clipboard -Raw; Add-Type -AssemblyName System.Windows.Forms; [Windows.Forms.Clipboard]::Clear(); [Console]::Out.Write($v)");
  if (result.status !== 0) throw new Error('The clipboard could not be read. Copy the value again and retry.');
  const value = result.stdout.replace(/^\uFEFF/, '').trim();
  if (!value) throw new Error('The clipboard is empty. Copy the value again and retry.');
  if (/\s/.test(value)) throw new Error('The clipboard holds more than one word, so it is not a password or key. Copy the value again and retry.');
  return value;
}
