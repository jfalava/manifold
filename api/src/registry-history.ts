/** @effect-diagnostics asyncFunction:off */
import { DateTime } from "effect";
import * as git from "isomorphic-git";
import * as http from "isomorphic-git/http/web";
import { MemoryFs } from "./memory-fs";
import type { Env } from "./types";

/** One registry entry as the history repo stores it, at `entries/{id}.json`. */
export interface RegistryHistoryFile {
  readonly id: string;
  readonly text: string;
}

export interface RegistryHistoryResult {
  /** The new commit, or null when nothing changed since the last export. */
  readonly commit: string | null;
  readonly files: number;
  readonly added: number;
  readonly changed: number;
  readonly removed: number;
}

export const REGISTRY_HISTORY_REPO = "registry";

const BRANCH = "main";
const DIR = "/repo";
const ENTRIES = "entries";
const TOKEN_TTL_SECONDS = 600;
export interface RegistryHistoryAuthor {
  readonly name: string;
  readonly email: string;
}

const DEFAULT_AUTHOR: RegistryHistoryAuthor = {
  name: "Manifold",
  email: "registry@manifold.local",
};

const isArtifactsError = (error: unknown, code: ArtifactsErrorCode): boolean =>
  error instanceof Error && "code" in error && error.code === code;

const openRepo = async (artifacts: Artifacts): Promise<ArtifactsRepo> => {
  try {
    return await artifacts.get(REGISTRY_HISTORY_REPO);
  } catch (error) {
    if (!isArtifactsError(error, "NOT_FOUND")) {
      throw error;
    }
  }

  try {
    await artifacts.create(REGISTRY_HISTORY_REPO, {
      description: "Manifold registry, one file per entry, committed nightly",
      setDefaultBranch: BRANCH,
    });
  } catch (error) {
    // Another export created it first.
    if (!isArtifactsError(error, "ALREADY_EXISTS")) {
      throw error;
    }
  }

  return artifacts.get(REGISTRY_HISTORY_REPO);
};

const fileName = (id: string): string => `${encodeURIComponent(id)}.json`;

/**
 * Commits the registry to the history repo when any file differs from the
 * branch head, and pushes without force. The head is fetched shallow, so the
 * push carries only the files that changed; a push racing another export is
 * rejected and the next run catches up, since every run writes the full state.
 */
export const pushRegistryHistory = async (
  artifacts: Artifacts,
  files: readonly RegistryHistoryFile[],
  nowMillis: number,
  author: RegistryHistoryAuthor = DEFAULT_AUTHOR,
): Promise<RegistryHistoryResult> => {
  const repo = await openRepo(artifacts);

  try {
    const info = await repo.info();
    const [head] = await repo.log({ ref: BRANCH, limit: 1 });
    const token = await repo.createToken("write", TOKEN_TTL_SECONDS);

    try {
      const password = token.plaintext.split("?expires=")[0] ?? "";
      const onAuth = () => ({ username: "x", password });
      const fs = new MemoryFs();
      const previous = new Map<string, string>();

      if (head === undefined) {
        await git.init({ fs, dir: DIR, defaultBranch: BRANCH });
      } else {
        await git.clone({
          fs,
          http,
          dir: DIR,
          url: info.remote,
          ref: BRANCH,
          singleBranch: true,
          depth: 1,
          noCheckout: true,
          noTags: true,
          onAuth,
        });

        const tree = await git.readTree({ fs, dir: DIR, oid: head.hash, filepath: ENTRIES });

        for (const entry of tree.tree) {
          previous.set(entry.path, entry.oid);
        }
      }

      const entries: git.TreeEntry[] = [];
      let added = 0;
      let changed = 0;

      for (const file of files) {
        const path = fileName(file.id);
        const oid = await git.writeBlob({
          fs,
          dir: DIR,
          blob: new TextEncoder().encode(file.text),
        });
        const before = previous.get(path);

        if (before === undefined) {
          added += 1;
        } else if (before !== oid) {
          changed += 1;
        }

        entries.push({ mode: "100644", path, oid, type: "blob" });
      }

      const written = new Set(entries.map((entry) => entry.path));
      const removed = [...previous.keys()].filter((path) => !written.has(path)).length;
      const result = { files: files.length, added, changed, removed };

      if (added + changed + removed === 0) {
        return { commit: null, ...result };
      }

      const tree = await git.writeTree({
        fs,
        dir: DIR,
        tree: [
          {
            mode: "040000",
            path: ENTRIES,
            oid: await git.writeTree({ fs, dir: DIR, tree: entries }),
            type: "tree",
          },
        ],
      });
      const signature = { ...author, timestamp: Math.floor(nowMillis / 1000), timezoneOffset: 0 };
      const day = DateTime.formatIsoDateUtc(DateTime.makeUnsafe(nowMillis));
      const commit = await git.writeCommit({
        fs,
        dir: DIR,
        commit: {
          message: `Registry on ${day}: ${added} added, ${changed} changed, ${removed} removed\n`,
          tree,
          parent: head === undefined ? [] : [head.hash],
          author: signature,
          committer: signature,
        },
      });

      await git.writeRef({ fs, dir: DIR, ref: `refs/heads/${BRANCH}`, value: commit, force: true });

      const push = await git.push({ fs, http, dir: DIR, url: info.remote, ref: BRANCH, onAuth });

      if (!push.ok) {
        throw new Error(`Registry history push was refused: ${push.error ?? "no reason given"}`);
      }

      return { commit, ...result };
    } finally {
      await repo.revokeToken(token.id);
    }
  } finally {
    repo[Symbol.dispose]();
  }
};

const resolveHistoryAuthor = (env: Env): RegistryHistoryAuthor => {
  const name = env.REGISTRY_HISTORY_AUTHOR_NAME?.trim();
  const email = env.REGISTRY_HISTORY_AUTHOR_EMAIL?.trim();
  const hostname = env.PUBLIC_HOSTNAME?.trim();

  return {
    name: name !== undefined && name.length > 0 ? name : DEFAULT_AUTHOR.name,
    email:
      email !== undefined && email.length > 0
        ? email
        : hostname !== undefined && hostname.length > 0
          ? `registry@${hostname}`
          : DEFAULT_AUTHOR.email,
  };
};

/** Exports the registry to its history repo; the nightly cron and `POST /v1/registry/history` run it. */
export const exportRegistryHistory = async (
  env: Env,
  nowMillis: number,
): Promise<RegistryHistoryResult> => {
  const artifacts = env.REGISTRY_HISTORY;

  if (!artifacts) {
    throw new Error("Registry history namespace is not configured");
  }

  const files = await env.MANIFOLD_SYNC.getByName("default").registryHistoryFiles();

  return pushRegistryHistory(artifacts, files, nowMillis, resolveHistoryAuthor(env));
};
