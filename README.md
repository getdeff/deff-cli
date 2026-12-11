# Deff CLI

**Start a coding task with your workspace already in context.**

Turn a Git checkout into a concise handoff, then send it to Claude Code, Codex, or Gemini via Antigravity from the same terminal. Deff reads the branch, recent commits, and changed paths for you. Pick the agent that fits the task and keep working in the checkout you already have.

## Quick start

Requires Git and Node.js 22+. Install the CLI from npm.

```sh
npm install --global @getdeff/deff-cli
```

For `run`, install the agent CLI you want to use and sign in through it. Deff finds the agent on your `PATH`. On macOS, Deff can also use the Antigravity CLI bundled with Gemini.app.

Open any Git project and try it.

```sh
deff-cli init
deff-cli context
deff-cli run --agent codex "Review the current changes and flag missing tests"
```

## From workspace to agent

| Command | What it does |
| --- | --- |
| `deff-cli init` | Creates `.deff/workspace.json` in the current Git worktree. Repeat it safely with your existing configuration. |
| `deff-cli context` | Prints Markdown with the workspace name, branch, up to five recent commits, and a summary of changed paths. Copy it into an existing chat or save it with `deff-cli context > handoff.md`. |
| `deff-cli run --agent <name> "<task>"` | Starts a local agent in the current worktree with your task and the Git context. Prints the response and returns an error when the run fails. |

Run these commands from the worktree root or any subdirectory. `context` and `run` work in a Git checkout before `init` too.

## Pick an agent

| Flag | Local CLI | Default model | Default effort |
| --- | --- | --- | --- |
| `--agent claude` | [Claude Code](https://code.claude.com/docs/en/headless) | Claude Opus 5.5 (`claude-opus-5-5`) | `medium` |
| `--agent codex` | [Codex](https://developers.openai.com/codex/noninteractive) | GPT-6.2 Astra (`gpt-6.2-astra`) | `medium` |
| `--agent gemini` | [Antigravity CLI](https://antigravity.google/docs/cli/headless/) (`agy`) | Gemini 4 Hydrogen (`gemini-4-hydrogen`) | `medium` |

```sh
deff-cli run --agent claude --effort high "Suggest a small refactor for this branch"
deff-cli run --agent codex --model gpt-6.2-sol "Summarize the changes for a PR"
deff-cli run --agent gemini "Find gaps in test coverage for the changed files"
```

Model access depends on your CLI and account. Use `--model` to select another model with any provider. Use `--effort` to change the reasoning level. Run `agy models` for Gemini model IDs available on your account.

`context` runs locally. `run` sends the task and context through the chosen provider's CLI, which applies its own workspace permissions. The context includes Git metadata and paths. The agent can inspect other files as allowed by its settings. A successful run indicates that the provider finished the turn. Use your project's tests or review to verify the result.

## Feedback and contributions

We’d love to hear how you use Deff CLI and what could work better. [Open an issue](https://github.com/getdeff/deff-cli/issues) to report a bug or suggest an improvement, or [send a pull request](https://github.com/getdeff/deff-cli/pulls) with a fix, a test, or a documentation update.

## Develop

```sh
npm test
node cli.mjs --help
npm pack --dry-run
```

Tests use temporary Git repositories and local stand-ins for the providers. They can run offline on macOS or Linux with Node.js and Git installed. No build step or npm dependencies are required. When contributing a provider change, include a protocol fixture or test case containing synthetic data.

## Workspace configuration

To give the checkout a display name, edit the file created by `deff-cli init`.

~~~json
{
  "version": 1,
  "name": "Orders service"
}
~~~

Without this file, Deff uses the worktree directory name. Keep the configuration in a regular file inside the worktree. A context summary shows up to 40 changed entries and reports how many more were omitted. It includes commit subjects and paths, so review the output before sharing it.

## Running in scripts

Deff writes the response to standard output and diagnostics to standard error. Use the exit status to decide whether the task completed. Success requires both a completion event and a successful provider exit. If a provider exits early, check its diagnostics, sign-in state, and model access. Deff runs the provider directly and passes the prompt through standard input.

~~~sh
deff-cli run --agent codex "Summarize this branch" > summary.md
~~~

The agent runs from the Git root even when invoked in a subdirectory. A review prompt uses the permissions already configured in the provider CLI. To request a task beginning with a dash, place `--` before the task.

## License and brand

Deff CLI is available under the [MIT license](LICENSE). See the [Deff name and logo guidelines](TRADEMARKS.md) for branding a fork.
