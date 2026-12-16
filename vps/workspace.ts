import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ExecResult, RepoResult, WorkspaceHost } from "../src/core/host";

function run(file: string, args: string[], cwd: string, timeoutMs: number, env?: Record<string, string>): Promise<ExecResult> {
  return new Promise((resolve) => {
    const child = spawn(file, args, { cwd, env: env === undefined ? process.env : { ...process.env, ...env }, timeout: timeoutMs, killSignal: "SIGKILL" });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", (error) => resolve({ exitCode: 1, stdout, stderr: error.message }));
    child.on("close", (code) => resolve({ exitCode: code ?? 1, stdout, stderr }));
  });
}

export function vpsWorkspaceHost(dataDir: string): WorkspaceHost {
  const reposDir = join(dataDir, "repos");
  mkdirSync(reposDir, { recursive: true });

  const bareRepo = async (repo: string): Promise<string> => {
    const safe = repo.replace(/[^a-zA-Z0-9._-]/g, "_");
    const path = join(reposDir, `${safe}.git`);
    if (!existsSync(path)) {
      mkdirSync(path, { recursive: true });
      await run("git", ["init", "--bare", path], reposDir, 30_000);
    }
    return path;
  };

  return {
    async ensureClone(repo, dir, branch): Promise<RepoResult> {
      const origin = await bareRepo(repo);
      if (existsSync(join(dir, ".git"))) return { ok: true, message: "Ready" };
      mkdirSync(dir, { recursive: true });
      const cloned = await run("git", ["clone", origin, dir], reposDir, 60_000);
      if (cloned.exitCode !== 0) return { ok: false, error: cloned.stderr.trim() || "git clone failed" };
      if (branch !== null) {
        const checked = await run("git", ["checkout", "-B", branch], dir, 30_000);
        if (checked.exitCode !== 0) return { ok: false, error: checked.stderr.trim() || "git checkout failed" };
      }
      return { ok: true, message: "Cloned" };
    },
    exec(command, options): Promise<ExecResult> {
      mkdirSync(options.cwd, { recursive: true });
      return run("bash", ["-lc", command], options.cwd, options.timeoutMs, options.env);
    },
    async readFile(path): Promise<string | null> {
      if (!existsSync(path)) return null;
      return readFileSync(path, "utf8");
    },
    async writeFile(path, content): Promise<void> {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, content, "utf8");
    },
    async pull(_repo, dir, branch): Promise<RepoResult> {
      const target = branch ?? "main";
      const res = await run("git", ["pull", "--ff-only", "origin", target], dir, 60_000);
      return res.exitCode === 0 ? { ok: true, message: res.stdout.trim() || "Up to date" } : { ok: false, error: res.stderr.trim() || "git pull failed" };
    },
    async save(_repo, dir, branch, message): Promise<RepoResult> {
      await run("git", ["add", "-A"], dir, 30_000);
      const status = await run("git", ["status", "--porcelain"], dir, 30_000);
      if (status.stdout.trim() === "") return { ok: true, message: "Nothing to save" };
      const committed = await run("git", ["commit", "-m", message], dir, 30_000);
      if (committed.exitCode !== 0) return { ok: false, error: committed.stderr.trim() || "git commit failed" };
      const target = branch ?? "HEAD";
      const pushed = await run("git", ["push", "-u", "origin", target], dir, 60_000);
      return pushed.exitCode === 0 ? { ok: true, message: "Saved" } : { ok: false, error: pushed.stderr.trim() || "git push failed" };
    },
  };
}
