#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { agents, runAgent } from './lib/agent.mjs';
import { context, init, workspaceRoot } from './lib/workspace.mjs';

const runUsage = 'deff-cli run --agent <claude|codex|gemini> [--model <id>] [--effort <level>] "<task>"';
const usage = [
  'Usage: deff-cli <command>',
  '',
  '  init       Create .deff/workspace.json in the Git worktree',
  '  context    Print workspace context as Markdown',
  '  run        Pass a task and workspace context to an agent',
  '',
  '  ' + runUsage,
  '  deff-cli --version',
].join('\n');

async function main([command, ...args]) {
  if (command === undefined || (command === '--help' && !args.length) ||
      (['init', 'context', 'run'].includes(command) && args.length === 1 && args[0] === '--help')) {
    console.log(usage);
    return;
  }
  if (command === 'run') {
    const { values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      options: {
        agent: { type: 'string' },
        model: { type: 'string' },
        effort: { type: 'string' },
      },
    });
    const task = positionals.join(' ').trim();
    if (!Object.hasOwn(agents, values.agent) || !task) throw new Error('Usage: ' + runUsage);
    const root = workspaceRoot();
    const prompt = '# Task\n\n' + task + '\n\n' + await context(root);
    await runAgent(root, prompt, values);
    return;
  }
  if (args.length) throw new Error(usage);
  switch (command) {
    case '--version': {
      const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
      console.log(version);
      return;
    }
    case 'init':
      init(workspaceRoot());
      return;
    case 'context':
      console.log(await context(workspaceRoot()));
      return;
    default:
      throw new Error(usage);
  }
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
