/** @effect-diagnostics asyncFunction:off */
/** @effect-diagnostics nodeBuiltinImport:off */
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";

import { describe, expect, it } from "vitest";

const run = (...flags: string[]) =>
  spawnSync("bun", ["index.ts", "debug", "program-status", ...flags], {
    cwd: new URL("..", import.meta.url).pathname,
    encoding: "utf8",
    timeout: 15_000,
  });

const interruptAfter = async (args: string[], ready: string) => {
  const child = spawn("bun", args, {
    cwd: new URL("..", import.meta.url).pathname,
    stdio: ["ignore", "pipe", "pipe"],
  });

  let stdout = "";
  let stderr = "";
  let interrupted = false;

  const interrupt = () => {
    if (!interrupted && (stdout + stderr).includes(ready)) {
      interrupted = true;
      child.kill("SIGINT");
    }
  };

  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    stdout += chunk;
    interrupt();
  });
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    stderr += chunk;
    interrupt();
  });

  try {
    await once(child, "close", { signal: AbortSignal.timeout(10_000) });
    expect(interrupted).toBe(true);
    expect(child.exitCode).toBe(130);

    return stdout;
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
    }
  }
};

describe("program status CLI", () => {
  it("registers help without emitting any reports", () => {
    const result = run("--help");
    expect(result.status).toBe(0);
    expect(result.stdout + result.stderr).toContain("--hold");
    expect(result.stdout + result.stderr).toContain("--terminator");
    expect(result.stdout).not.toContain("\u001b]7501;");
  });

  it("refuses non-TTY stdout unless forced", () => {
    const result = run("--state", "done");
    expect(result.status).toBe(1);
    expect(result.stdout + result.stderr).toContain("TTY stdout");
    expect(result.stdout).not.toContain("\u001b]7501;");
  });

  it.each(["done", "error"])("leaves %s intact on successful exit", (state) => {
    const result = run("--force", "--state", state, "--message", "Demo");
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(`\u001b]7501;state=${state}:msg=RGVtbw==\u001b\\`);
    expect(result.stderr).toContain(`Emitted ${state}`);
  });

  it("supports every payload flag and BEL through the real entry point", () => {
    const result = run(
      "--force",
      "--state",
      "blocked",
      "--kind",
      "question",
      "--progress",
      "0",
      "--id",
      "demo/child",
      "--app",
      "test-app",
      "--title",
      "café",
      "--message",
      "a:b;c=d",
      "--terminator",
      "bel",
    );

    expect(result.status).toBe(0);
    expect(result.stdout).toBe(
      "\u001b]7501;state=blocked:id=demo/child:kind=question:progress=0:app=test-app:title=Y2Fmw6k=:msg=YTpiO2M9ZA==\u0007",
    );
  });

  it.each([
    ["--kind", "auth"],
    ["--hold"],
    ["--progress", "0"],
    ["--state", "done", "--progress", "0"],
    ["--state", "idle", "--kind", "auth"],
    ["--state", "working", "--interval", "1"],
    ["--state", "clear", "--hold"],
    ["--state", "clear", "--title", "No"],
    ["--interval", "0"],
    ["--interval", "-1"],
    ["--interval", "Infinity"],
    ["--state", "unknown"],
    ["--state", "working", "--progress", "101"],
    ["--state", "idle", "--message", "\u001b]0;injected\u0007"],
  ])("rejects invalid flags before emitting: %j", (...flags) => {
    const result = run("--force", ...flags);
    expect(result.status).toBe(1);
    expect(result.stdout).not.toContain("\u001b]7501;");
  });

  it("warns only for an explicit terminal-wide clear", () => {
    const root = run("--force", "--state", "clear");
    expect(root.status).toBe(0);
    expect(root.stdout).toBe("\u001b]7501;state=clear\u001b\\");
    expect(root.stderr).toContain("ALL program status records");
    const child = run("--force", "--state", "clear", "--id", "demo");
    expect(child.status).toBe(0);
    expect(child.stdout).toBe("\u001b]7501;state=clear:id=demo\u001b\\");
    expect(child.stderr).not.toContain("ALL program status records");
  });

  it.each(["0.001", "0.0000001"])(
    "runs the tour with interval %s and clears only its subtree",
    (interval) => {
      const result = run("--force", "--interval", interval);
      expect(result.status).toBe(0);
      const sequences = result.stdout.split("\u001b\\").filter(Boolean);
      const reports = sequences.filter((sequence) => sequence.startsWith("\u001b]7501;"));

      const titles = sequences
        .filter((sequence) => sequence.startsWith("\u001b]2;"))
        .map((sequence) => sequence.slice(4));

      expect(titles.slice(0, 5)).toEqual([
        "manifold: Idle",
        "manifold: Working, indeterminate",
        "manifold: Working 0%",
        "manifold: Working 37%",
        "manifold: Working 100%",
      ]);
      expect(titles).toContain("manifold: Waiting for permission 37%");
      expect(titles).toContain("manifold: Waiting for auth 37%");
      expect(titles).toContain("manifold: Clear build subtree, keep sibling");
      // The final root record keeps its title; the window title resets after it.
      expect(titles.at(-1)).toBe("");
      const roots = reports.filter((report) => !report.includes(":id="));
      expect(
        roots.map((report) =>
          Buffer.from(
            report
              .split(":")
              .find((field) => field.startsWith("title="))
              ?.slice(6) ?? "",
            "base64",
          ).toString("utf8"),
        ),
      ).toEqual([...titles.slice(0, -1), "manifold: Done"]);

      for (const state of ["idle", "working", "blocked", "done", "error", "clear"]) {
        expect(reports.some((report) => report.startsWith(`\u001b]7501;state=${state}`))).toBe(
          true,
        );
      }

      for (const kind of ["permission", "question", "auth"]) {
        expect(reports.some((report) => report.includes(`:kind=${kind}:progress=37`))).toBe(true);
        expect(
          reports.some(
            (report) => report.includes(`:kind=${kind}:`) && !report.includes(":progress="),
          ),
        ).toBe(true);
      }

      expect(reports).toContain("\u001b]7501;state=working:id=manifold-status-demo/sibling");
      expect(reports).not.toContain("\u001b]7501;state=clear");
      expect(reports.at(-2)).toBe("\u001b]7501;state=clear:id=manifold-status-demo");
      expect(
        result.stdout.endsWith(
          "\u001b]7501;state=done:app=manifold:title=bWFuaWZvbGQ6IERvbmU=:msg=UHJvZ3JhbSBzdGF0dXMgdG91ciBmaW5pc2hlZA==\u001b\\\u001b]2;\u001b\\",
        ),
      ).toBe(true);
    },
  );

  it("resets a held child on an immediate interrupt without resetting the root", async () => {
    const stdout = await interruptAfter(
      [
        "index.ts",
        "debug",
        "program-status",
        "--force",
        "--state",
        "blocked",
        "--kind",
        "auth",
        "--id",
        "demo/child",
        "--app",
        "manifold",
        "--hold",
      ],
      "Holding until Ctrl-C.",
    );

    expect(stdout).toBe(
      "\u001b]7501;state=blocked:id=demo/child:kind=auth:app=manifold\u001b\\\u001b]7501;state=idle:id=demo/child:app=manifold\u001b\\",
    );
  });

  it("clears tour children and reports root idle on interruption", async () => {
    const stdout = await interruptAfter(
      [
        "index.ts",
        "debug",
        "program-status",
        "--force",
        "--interval",
        "0.02",
        "--terminator",
        "bel",
      ],
      "\u001b]7501;state=working:id=manifold-status-demo/sibling:app=manifold-worker",
    );

    expect(stdout.startsWith("\u001b]2;manifold: Idle\u0007")).toBe(true);
    expect(stdout).toContain(
      "\u001b]7501;state=blocked:id=manifold-status-demo/build/approval:kind=permission",
    );
    expect(
      stdout.endsWith(
        "\u001b]7501;state=clear:id=manifold-status-demo\u0007\u001b]7501;state=idle:app=manifold:title=bWFuaWZvbGQ6IENhbmNlbGxlZA==\u0007\u001b]2;\u0007",
      ),
    ).toBe(true);
    expect(stdout).not.toContain("\u001b]7501;state=clear\u0007");
  });
});
