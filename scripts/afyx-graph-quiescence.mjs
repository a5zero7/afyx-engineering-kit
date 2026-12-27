import { execFileSync } from 'node:child_process';
import { resolve, normalize, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync, realpathSync } from 'node:fs';

// Launcher, daemon dan fallback resmi menjalankan entry JS yang sama.
// Pemeriksaan dilakukan setelah runtime lama dipindahkan, sebelum publikasi.
function commands() {
  // Starting PowerShell with CIM takes 2-3 s on an idle machine and longer on a busy one.
  const opts = { encoding:'utf8', windowsHide:true, timeout:30000, maxBuffer:8*1024*1024 };
  if (process.platform === 'win32') {
    const script = String.raw`
      $ErrorActionPreference='Stop'
      [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
      # A process that is just starting or exiting has no command line yet or any more. Look at that
      # process again: gone means it cannot write; still unreadable is reported as an empty row.
      $rows=@(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | ForEach-Object {
        $process=$_
        for ($i=0; $process -and !$process.CommandLine -and $i -lt 10; $i++) {
          Start-Sleep -Milliseconds 200
          $process=Get-CimInstance Win32_Process -Filter "ProcessId=$($_.ProcessId) AND Name='node.exe'"
        }
        if ($process) { [string]$process.CommandLine }
      })
      ConvertTo-Json -Compress -InputObject $rows`;
    return JSON.parse(execFileSync(join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
      ['-NoProfile','-NonInteractive','-Command',script],opts));
  }
  if (!['linux','darwin'].includes(process.platform)) throw Error('platform');
  return execFileSync('/bin/ps',['-Aww','-o','args='],opts).trim().split('\n');
}

export function assertQuiescent(root, rows = commands()) {
  const canonical = p => process.platform === 'linux' ? normalize(p) : normalize(p).toLowerCase();
  const target = canonical(resolve(root));
  if (!rows.every(Boolean) || !rows.some(row => row.includes('afyx-graph-quiescence.mjs'))) throw Error('inventory');
  for (const row of rows) {
    const command = row.replaceAll('"','');
    if (!/afyx-graph\.js(?:\s|$)/i.test(command)) continue;
    const entry = command.match(/(?:^|\s)([^\s]*[\\/]afyx-graph\.js)(?:\s|$)/i)?.[1];
    if (!entry || !isAbsolute(entry) || canonical(entry).startsWith(target + join('/','current')) || !existsSync(entry) ||
        canonical(realpathSync(entry)).startsWith(target + join('/','current'))) {
      throw Error('writer');
    }
  }
}

/** Why the runtime may not be replaced. Every reason refuses; none is treated as proof of an idle runtime. */
export function refusalReason(error) {
  if (error?.message === 'writer') return 'a Graph process of this installation is still running';
  if (error?.code === 'ETIMEDOUT') return 'the process list did not arrive in time';
  return 'the process list could not be read completely';
}

function isMainModule() {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
}

if (isMainModule()) {
  try { assertQuiescent(process.argv[2]); }
  catch (error) {
    console.error(`GRAPH_RESTART_REQUIRED: ${refusalReason(error)}. The runtime was not replaced. Close hosts, daemons and Graph CLI sessions normally, then run the update again.`);
    process.exitCode = 1;
  }
}
