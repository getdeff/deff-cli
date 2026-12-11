import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { delimiter } from 'node:path';
import { createInterface } from 'node:readline';
import { stripVTControlCharacters } from 'node:util';

export const agents = {
  claude: {
    model: 'claude-opus-5-5',
    effort: 'medium',
    levels: ['low', 'medium', 'high', 'xhigh', 'max'],
    args: (model, effort) => ['-p', '--output-format', 'stream-json', '--verbose', '--model', model, '--effort', effort],
  },
  codex: {
    model: 'gpt-6.2-astra',
    effort: 'medium',
    levels: ['low', 'medium', 'high', 'xhigh'],
    args: (model, effort) => ['exec', '--json', '--model', model, '-c', `model_reasoning_effort="${effort}"`, '-'],
  },
  gemini: {
    command: 'agy',
    model: 'gemini-4-hydrogen',
    effort: 'medium',
    levels: ['low', 'medium', 'high', 'xhigh', 'max'],
    args: (model, effort) => ['--input-format', 'stream-json', '--output-format', 'stream-json', '--model', model, '--effort', effort],
  },
};

function diagnostic(value, fallback) {
  if (typeof value === 'string' && value.trim()) return value;
  if (typeof value?.message === 'string' && value.message.trim()) return value.message;
  return fallback;
}

function updateRun(agent, event, result) {
  if (agent === 'codex') {
    if (event.type === 'item.completed' && event.item?.type === 'agent_message' &&
        typeof event.item.text === 'string') {
      console.log(stripVTControlCharacters(event.item.text));
    }
    if (event.type === 'turn.completed') result.completed = true;
    if (event.type === 'turn.failed') result.failure = diagnostic(event.error, 'Codex reported a failed turn.');
    return;
  }
  if (agent === 'gemini') {
    if (event.event !== 'result') return;
    if (event.result?.status === 'SUCCESS') {
      const response = event.result.response;
      if (response != null && typeof response !== 'string') {
        result.failure = 'Gemini returned an invalid response.';
        return;
      }
      if (response) console.log(stripVTControlCharacters(response.trimEnd()));
      result.completed = true;
    } else {
      result.failure = diagnostic(event.result?.error, 'Gemini reported an unsuccessful result.');
    }
    return;
  }
  if (event.type !== 'result') return;
  if (event.subtype === 'success' && !event.is_error) {
    if (typeof event.result === 'string' && event.result) console.log(stripVTControlCharacters(event.result));
    result.completed = true;
  } else {
    // An API error can arrive as a "success" subtype flagged is_error, with the reason in the result text.
    const subtype = event.subtype && event.subtype !== 'success' ? ` (${event.subtype})` : '';
    result.failure = diagnostic(event.result, `Claude reported an unsuccessful result${subtype}.`);
  }
}

async function execute(agent, command, args, root, prompt) {
  const bundle = '/Applications/Gemini.app/Contents/Helpers';
  const env = command === 'agy' && process.platform === 'darwin' && existsSync(bundle + '/agy')
    ? { ...process.env, PATH: [process.env.PATH, bundle].filter(Boolean).join(delimiter) }
    : process.env;
  const child = spawn(command, args, { cwd: root, env, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
  const exit = new Promise(resolveExit => {
    child.once('error', error => resolveExit({ error }));
    child.once('close', (code, signal) => resolveExit({ code, signal }));
  });
  let inputError;
  child.stdin.on('error', error => { inputError = error; });
  const input = agent === 'gemini' ? JSON.stringify({ event: 'user', message: { content: prompt } }) : prompt;
  child.stdin.end(input + '\n');

  // A CI runner can signal only this process instead of the terminal process group.
  let interrupted;
  function forward(signal) {
    interrupted = signal;
    child.kill(signal);
  }
  process.on('SIGINT', forward);
  process.on('SIGTERM', forward);
  const result = {};
  let outcome;
  try {
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    for await (const line of lines) {
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        // Some providers mix progress notices with protocol events.
        continue;
      }
      if (event && typeof event === 'object') updateRun(agent, event, result);
    }
    outcome = await exit;
  } finally {
    process.off('SIGINT', forward);
    process.off('SIGTERM', forward);
    if (!outcome) child.kill();
  }

  const { code, signal, error } = outcome;
  if (error?.code === 'ENOENT') throw new Error(`Could not find "${command}" on PATH. Install its CLI and sign in first.`);
  if (error) throw error;
  if (result.failure) throw new Error(stripVTControlCharacters(result.failure));
  if (signal || interrupted) throw new Error(`${agent} was interrupted by ${signal ?? interrupted}.`);
  if (code !== 0) throw new Error(`${agent} exited with code ${code}.`);
  if (inputError) throw new Error(`Could not send the prompt to ${agent}: ${inputError.message}`);
  if (!result.completed) throw new Error(`${agent} exited without a successful completion event.`);
}

export async function runAgent(root, prompt, { agent, model, effort }) {
  const adapter = agents[agent];
  const selectedModel = model ?? adapter.model;
  const selectedEffort = effort ?? adapter.effort;
  if (!/^[\w][\w./:@-]*$/.test(selectedModel)) throw new Error('Provide a valid model ID.');
  if (!adapter.levels.includes(selectedEffort)) {
    throw new Error(`Supported effort levels for ${agent}: ${adapter.levels.join(', ')}.`);
  }

  await execute(agent, adapter.command ?? agent, adapter.args(selectedModel, selectedEffort), root, prompt);
}
