import { execFileSync, spawn } from 'node:child_process';
import {
  closeSync, constants, fstatSync, linkSync, lstatSync, mkdirSync, mkdtempSync,
  openSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { basename, join } from 'node:path';

function git(cwd, ...args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

export function workspaceRoot() {
  try {
    return git(process.cwd(), 'rev-parse', '--show-toplevel').replace(/\r?\n$/, '');
  } catch {
    throw new Error('Run this command inside a Git working tree with Git installed.');
  }
}

function configDirectory(root, create = false) {
  const directory = join(root, '.deff');
  if (create) {
    try {
      mkdirSync(directory, { recursive: true });
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
  const stat = lstatSync(directory, { throwIfNoEntry: false });
  if (stat && !stat.isDirectory()) throw new Error('.deff must be a directory inside the worktree.');
  return directory;
}

export function init(root) {
  const directory = configDirectory(root, true);
  const workspace = join(directory, 'workspace.json');
  const config = { version: 1, name: basename(root) };

  // Publish the completed draft without overwriting a concurrent initializer.
  const stagingDirectory = mkdtempSync(join(directory, 'init-'));
  const draft = join(stagingDirectory, 'workspace.json');
  try {
    writeFileSync(draft, JSON.stringify(config, null, 2) + '\n');
    linkSync(draft, workspace);
    console.log(`Created ${workspace}`);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    if (!lstatSync(workspace).isFile()) throw new Error('.deff/workspace.json must be a regular file.');
    console.log(`Workspace configuration already exists at ${workspace}`);
  } finally {
    rmSync(stagingDirectory, { recursive: true, force: true });
  }
}

function workspaceName(root) {
  const configPath = join(configDirectory(root), 'workspace.json');
  let fd;
  try {
    if (!lstatSync(configPath).isFile()) throw new Error('Expected a regular file.');
    fd = openSync(configPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error('Expected a regular file.');
    const config = JSON.parse(readFileSync(fd, 'utf8'));
    if (typeof config?.name === 'string' && config.name.trim()) return config.name;
  } catch (error) {
    if (error.code !== 'ENOENT') {
      const reason = error instanceof SyntaxError ? 'Invalid JSON.' : error.message;
      throw new Error(`Could not read .deff/workspace.json: ${reason}`, { cause: error });
    }
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  return basename(root);
}

// Keep repository-controlled values on a single line and escape Markdown syntax.
function markdown(text) {
  return text.replace(/[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/g, character =>
    '\\u' + character.charCodeAt(0).toString(16).padStart(4, '0'))
    .replace(/[\\`*_{}\[\]<>#|]/g, '\\$&');
}

async function changes(root) {
  // Porcelain -z emits rename/copy destinations before their original paths.
  // Stream all entries to count them, retaining only the first page for display.
  const child = spawn('git', ['status', '--porcelain=v1', '-z', '--untracked-files=normal'], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const exit = new Promise(resolve => {
    child.once('error', error => resolve({ error }));
    child.once('close', code => resolve({ code }));
  });
  const limit = 40;
  const files = [];
  let count = 0;
  let remainder = '';
  let rename;
  child.stdout.setEncoding('utf8');
  for await (const chunk of child.stdout) {
    const records = (remainder + chunk).split('\0');
    remainder = records.pop();
    for (const record of records) {
      if (rename) {
        if (count <= limit) files.push(`- ${rename.status} ${markdown(record)} → ${markdown(rename.path)}`);
        rename = undefined;
        continue;
      }
      const status = record.slice(0, 2).trim();
      const path = record.slice(3);
      count++;
      if (/[RC]/.test(status)) rename = { status, path };
      else if (count <= limit) files.push(`- ${status} ${markdown(path)}`);
    }
  }
  const { code, error } = await exit;
  if (error) throw error;
  if (code !== 0 || remainder || rename) throw new Error('Could not read the Git working tree status.');
  if (count > files.length) files.push(`- … and ${count - files.length} more`);
  return files;
}

export async function context(root) {
  let head;
  try {
    head = git(root, 'rev-parse', '--verify', '--quiet', '--short', 'HEAD').trimEnd();
  } catch (error) {
    if (error.status !== 1) throw error;
  }
  const branch = git(root, 'branch', '--show-current').trimEnd() || `detached at ${head}`;
  const commits = head
    ? git(root, 'log', '--no-show-signature', '--no-color', '-5', '--format=%h %s', 'HEAD', '--').trimEnd().split('\n').map(markdown)
    : [];
  const files = await changes(root);
  return [
    `# Workspace ${markdown(workspaceName(root))}`,
    '',
    `- Branch: ${markdown(branch)}`,
    '',
    '## Recent commits',
    ...(commits.length ? commits.map(commit => `- ${commit}`) : ['- No commits yet']),
    '',
    '## Working tree',
    ...(files.length ? files : ['- Clean']),
  ].join('\n');
}
