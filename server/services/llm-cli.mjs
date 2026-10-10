import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "cross-spawn";

import { SongYueError } from "../songyue/errors.mjs";

// Order matters: the bare name first covers the Unix shim, and .cmd/.ps1 are the Windows wrappers
// that npm installs (opencode and claude both live behind one of these).
const WINDOWS_EXECUTABLE_EXTENSIONS = ["", ".cmd", ".exe", ".ps1", ".bat"];

/** Writing lyrics and four style prompts is a long generation, not a quick chat reply. */
const CLI_TIMEOUT_MS = 180_000;
const VERSION_TIMEOUT_MS = 10_000;
/** Looking at several pictures takes longer than writing: each one is opened and examined. */
const IMAGE_CLI_TIMEOUT_MS = 420_000;

/**
 * Cheap existence check: scans PATH for a file with the command's name and never spawns, so the
 * settings screen can poll this without paying for a subprocess every few seconds.
 */
export function isCommandInstalled(command, env = process.env) {
  const pathValue = env.PATH || env.Path || "";
  const directories = pathValue.split(path.delimiter).filter(Boolean);
  for (const directory of directories) {
    for (const extension of WINDOWS_EXECUTABLE_EXTENSIONS) {
      try {
        if (existsSync(path.join(directory, `${command}${extension}`))) return true;
      } catch {
        // Unreadable PATH entries are skipped rather than failing the whole check.
      }
    }
  }
  return false;
}

// cross-spawn resolves the real .cmd/.ps1 wrapper on Windows while still passing arguments through
// argv instead of a shell string, so a prompt containing &, |, ` or $() cannot become a second
// command.
function runCommand(command, args, { timeoutMs = CLI_TIMEOUT_MS, stdin, cwd } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { timeout: timeoutMs, windowsHide: true, cwd });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk) => { stdout += chunk; });
    child.stderr?.on("data", (chunk) => { stderr += chunk; });
    child.on("error", (error) => reject(error));
    child.on("close", (code) => {
      if (code !== 0) {
        reject(new SongYueError(`${command} 실행에 실패했습니다 (종료 코드 ${code}): ${stderr.trim().slice(0, 400)}`, {
          code: "LLM_CLI_EXIT",
          status: 502,
        }));
        return;
      }
      resolve(stdout);
    });
    if (stdin !== undefined) child.stdin?.end(stdin);
  });
}

// Both CLIs colour their output and print a header line; a JSON parser cannot see through either.
const ANSI_PATTERN = /\u001B\[[0-9;?]*[A-Za-z]/g;

export function cleanCliOutput(text) {
  const lines = stripAnsi(text)
    .split(/\r?\n/)
    // e.g. "> build · big-pickle" - which agent and model opencode picked.
    .filter((line) => !/^\s*>\s/.test(line))
    .filter((line) => line.trim().length > 0);
  return lines.join("\n").trim();
}

function stripAnsi(text) {
  return String(text ?? "").replace(ANSI_PATTERN, "");
}

function unwrapFence(text) {
  const trimmed = cleanCliOutput(text);
  const match = /^```[a-zA-Z]*\s*\n?([\s\S]*?)\n?```$/.exec(trimmed);
  return match ? match[1].trim() : trimmed;
}

export async function checkCliAvailable(command, { deep = false, spawnImpl = runCommand } = {}) {
  if (!deep) return { available: isCommandInstalled(command), version: null };
  try {
    return { available: true, version: cleanCliOutput(await spawnImpl(command, ["--version"], { timeoutMs: VERSION_TIMEOUT_MS })) };
  } catch {
    return { available: false, version: null };
  }
}

/**
 * `claude -p` with the system prompt as a flag and the user prompt on stdin.
 * The prompt is a multi-KB argument here, and a large argument routed through the Windows .cmd
 * wrapper gets mangled, so stdin is the only reliable channel.
 */
export async function askClaudeCli(systemPrompt, userPrompt) {
  try {
    const output = await runCommand("claude", ["-p", "--system-prompt", systemPrompt], { stdin: userPrompt });
    return unwrapFence(output);
  } catch (error) {
    throw new SongYueError(`Claude CLI 실행에 실패했습니다: ${error instanceof Error ? error.message : String(error)}`, {
      code: "LLM_CLI_FAILED",
      status: 502,
    });
  }
}

/**
 * The same call, with the model allowed to open the picture files named in the prompt: the Read tool is the only tool
 * it gets, and only the folders of those pictures are made readable.
 */
export async function askClaudeCliWithImages(systemPrompt, userPrompt, { dirs = [] } = {}) {
  const args = ["-p", "--system-prompt", systemPrompt, "--allowedTools", "Read"];
  for (const dir of dirs) args.push("--add-dir", dir);
  try {
    return unwrapFence(await runCommand("claude", args, { stdin: userPrompt, timeoutMs: IMAGE_CLI_TIMEOUT_MS }));
  } catch (error) {
    throw new SongYueError(`Claude CLI로 그림을 분석하지 못했습니다: ${error instanceof Error ? error.message : String(error)}`, {
      code: "LLM_CLI_FAILED",
      status: 502,
    });
  }
}

/**
 * `codex exec` reads the combined prompt from stdin. Running in the OS temporary directory keeps
 * project instructions and files out of a creative-writing request, while read-only and ephemeral
 * mode prevent the agent from modifying files or leaving a resumable session behind.
 */
export async function askCodexCli(systemPrompt, userPrompt, { model, spawnImpl = runCommand } = {}) {
  const args = ["exec", "--ephemeral", "--sandbox", "read-only", "--skip-git-repo-check", "--color", "never"];
  if (model) args.push("--model", model);
  args.push("-");
  const combined = `${systemPrompt}\n\n${userPrompt}`;
  try {
    const output = await spawnImpl("codex", args, { stdin: combined, cwd: os.tmpdir() });
    return unwrapFence(output);
  } catch (error) {
    throw new SongYueError(`Codex CLI 실행에 실패했습니다: ${error instanceof Error ? error.message : String(error)}`, {
      code: "LLM_CLI_FAILED",
      status: 502,
    });
  }
}

/**
 * `opencode run` with the message on stdin - verified to work with no positional message, which is
 * what keeps a large lyric-generation prompt out of the argument list.
 */
export async function askOpencodeCli(systemPrompt, userPrompt, { model, agent } = {}) {
  const args = ["run", "--pure"];
  if (model) args.push("--model", model);
  if (agent) args.push("--agent", agent);
  const combined = `${systemPrompt}\n\n${userPrompt}`;
  try {
    const output = await runCommand("opencode", args, { stdin: combined });
    return unwrapFence(output);
  } catch (error) {
    throw new SongYueError(`OpenCode CLI 실행에 실패했습니다: ${error instanceof Error ? error.message : String(error)}`, {
      code: "LLM_CLI_FAILED",
      status: 502,
    });
  }
}

export const CLI_PROVIDERS = {
  "claude-cli": { command: "claude", ask: askClaudeCli, askWithImages: askClaudeCliWithImages },
  "codex-cli": { command: "codex", ask: askCodexCli },
  "opencode-cli": { command: "opencode", ask: askOpencodeCli },
};

export function isCliProvider(provider) {
  return Object.hasOwn(CLI_PROVIDERS, provider);
}
