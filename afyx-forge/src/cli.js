/**
 * Afyx Forge Core — CLI Interface
 */

import fs from 'node:fs';
import path from 'node:path';
import { createForgePlan, runDoctor, FORGE_CORE_VERSION, refineTaskDirective, createForgeProfiles } from './index.js';

function printHelp() {
  console.log(`
Afyx Forge Core v${FORGE_CORE_VERSION} — engineering plans and guidance

Usage:
  afyx-forge <command> [options]

Commands:
  plan                  Turn a task into a plan with checks for completion
  refine                Restate a task given with --task <text>
  profiles              List domain profiles [--domain <name>]
  doctor                Check hosts, runtime components, and governance gates
  version               Show the version
  help                  Show this help

Options for plan:
  --task <text>         The task itself
  --task-file <path>    Read the task from a text or Markdown file
  --format <type>       json (default) or markdown
  --output <path>       Write the result to a file instead of the terminal

Global options:
  -v, --version         Show the version
  -h, --help            Show this help

Examples:
  afyx-forge doctor
  afyx-forge plan --task "Fix NullPointerException in checkout payment settlement"
  afyx-forge plan --task-file ./task-description.md --format markdown
  afyx-forge plan --task-file ./task.md --output ./plan.json
`);
}

export async function runCli(args = process.argv.slice(2)) {
  if (args.length === 0 || args.includes('-h') || args.includes('--help') || args[0] === 'help') {
    printHelp();
    return 0;
  }

  if (args.includes('-v') || args.includes('--version') || args[0] === 'version') {
    console.log(`afyx-forge ${FORGE_CORE_VERSION} (Afyx Forge Core Alpha - Bounded Engineering Guidance)`);
    return 0;
  }

  const command = args[0];

  if (command === 'refine' || command === 'profiles') {
    try {
      const option = command === 'refine' ? '--task' : '--domain';
      if (args.length !== 1 && (args.length !== 3 || args[1] !== option)) throw new Error('Unsupported command arguments.');
      if (command === 'refine' && args.length !== 3) throw new Error('--task is required.');
      const result = command === 'refine' ? refineTaskDirective(args[2]) : createForgeProfiles({ domain: args[2] });
      console.log(JSON.stringify(result, null, 2));
      return 0;
    } catch (error) { console.error(`Error: ${error.message}`); return 1; }
  }

  if (command === 'doctor') {
    const diagnostic = runDoctor();
    console.log(JSON.stringify(diagnostic, null, 2));
    return 0;
  }

  if (command === 'plan') {
    let taskText = '';
    let taskFile = '';
    let format = 'json';
    let outputPath = '';

    for (let i = 1; i < args.length; i++) {
      if (args[i] === '--task' && args[i + 1]) {
        taskText = args[++i];
      } else if (args[i] === '--stdin') {
        const buffer = Buffer.alloc(262145);
        let length = 0;
        while (length < buffer.length) {
          const count = fs.readSync(0, buffer, length, buffer.length - length, null);
          if (!count) break;
          length += count;
        }
        if (length === buffer.length) {
          console.error('Task stdin exceeds the byte limit.');
          return 1;
        }
        taskText = buffer.toString('utf8', 0, length);
      } else if (args[i] === '--task-file' && args[i + 1]) {
        taskFile = args[++i];
      } else if (args[i] === '--format' && args[i + 1]) {
        format = args[++i].toLowerCase();
      } else if (args[i] === '--output' && args[i + 1]) {
        outputPath = args[++i];
      }
    }

    if (!taskText && !taskFile) {
      console.error('Error: Either --task or --task-file must be provided for "plan".');
      return 1;
    }

    try {
      const plan = createForgePlan({ taskText, taskFile, format });
      const rendered = typeof plan === 'string' ? plan : JSON.stringify(plan, null, 2);

      if (outputPath) {
        const resolvedOut = path.resolve(outputPath);
        fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
        fs.writeFileSync(resolvedOut, rendered + '\n', 'utf8');
        console.log(`Plan written to: ${resolvedOut}`);
      } else {
        console.log(rendered);
      }

      // If refused unsafe, exit with status 2 to indicate safety refusal
      if (typeof plan === 'object' && plan.status === 'REFUSED_UNSAFE') {
        return 2;
      }

      return 0;
    } catch (err) {
      console.error(`Error: ${err.message}`);
      return 1;
    }
  }

  console.error(`Unknown command: ${command}`);
  printHelp();
  return 1;
}

