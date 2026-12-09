import { spawn } from "node:child_process";

const MAX_CLI_BYTES = 1024 * 1024;
const CLI_TIMEOUT_MS = 8000;

// memory.sh execs Bun. Run that wrapper directly with a fixed argument vector;
// write payloads go to stdin, never through a shell string or a temporary file.
export function runMemoryCli(config, command, scope, { flags = [], operand, input, signal }) {
  signal.throwIfAborted();
  const args = [command, "--root", config.memoryRoot, "--space", scope, "--backend", "sqlite", ...flags];
  if (operand !== undefined) args.push("--", operand);
  const overflow = new AbortController();
  const deadline = AbortSignal.timeout(CLI_TIMEOUT_MS);
  const child = spawn(config.memoryCli, args, {
    cwd: config.workspace,
    stdio: ["pipe", "pipe", "pipe"],
    signal: AbortSignal.any([signal, deadline, overflow.signal]),
    killSignal: "SIGKILL",
    shell: false,
  });
  return new Promise((resolve, reject) => {
    let bytes = 0;
    let childError;
    let inputError;
    const stdout = [], stderr = [];
    const collect = (chunks) => (chunk) => {
      if (overflow.signal.aborted) return;
      bytes += chunk.length;
      if (bytes > MAX_CLI_BYTES) overflow.abort();
      else chunks.push(chunk);
    };
    child.stdout.on("data", collect(stdout));
    child.stderr.on("data", collect(stderr));
    child.on("error", (error) => { childError = error; });
    child.stdin.on("error", (error) => { inputError = error; });
    // Also wait for close after AbortError or a spawn error: DSH must not
    // consider the call settled while the subprocess can still be writing.
    child.once("close", (code, killedBy) => {
      try {
        signal.throwIfAborted();
        if (overflow.signal.aborted) throw new Error("Memory CLI output exceeded 1 MiB. Use a narrower search or read a page.");
        if (deadline.aborted) throw new Error("Memory CLI timed out. Check the current memory state before retrying a write.");
        if (childError) throw new Error(`Could not run memory.sh (${childError.code ?? "unknown error"}). Check the configured executable and workspace.`);
        if (code !== 0) {
          let message;
          try { message = JSON.parse(Buffer.concat(stderr).toString("utf8")).error?.message; } catch { /* use the exit status */ }
          throw new Error(`Memory CLI ${command} failed: ${typeof message === "string" ? message.slice(0, 1000) : (killedBy ?? `exit ${code}`)}`);
        }
        if (inputError) throw new Error("Could not send the memory write payload. Read the current state before retrying.");
        let value;
        try { value = JSON.parse(Buffer.concat(stdout).toString("utf8")); } catch { throw new Error("Memory CLI did not return valid JSON."); }
        if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Unexpected memory CLI response.");
        resolve(value);
      } catch (error) { reject(error); }
    });
    child.stdin.end(input);
  });
}
