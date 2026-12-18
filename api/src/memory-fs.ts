/** @effect-diagnostics asyncFunction:off */

/**
 * The file system calls isomorphic-git makes, kept in memory because a Worker
 * has no disk. Errors carry Node's `code` (ENOENT, EEXIST, …), which
 * isomorphic-git branches on.
 */
type Node = { readonly kind: "file"; readonly data: Uint8Array } | { readonly kind: "dir" };

const fsError = (code: string, path: string): Error =>
  Object.assign(new Error(`${code}: ${path}`), { code });

const normalize = (path: string): string =>
  `/${path
    .split("/")
    .filter((part) => part !== "" && part !== ".")
    .join("/")}`;

const parentOf = (path: string): string => path.slice(0, path.lastIndexOf("/")) || "/";

const stats = (node: Node) => ({
  size: node.kind === "file" ? node.data.byteLength : 0,
  mode: node.kind === "file" ? 0o10_0644 : 0o04_0000,
  mtimeMs: 0,
  ctimeMs: 0,
  dev: 0,
  ino: 0,
  uid: 0,
  gid: 0,
  isFile: () => node.kind === "file",
  isDirectory: () => node.kind === "dir",
  isSymbolicLink: () => false,
});

export class MemoryFs {
  private readonly nodes = new Map<string, Node>([["/", { kind: "dir" }]]);

  private node(path: string): Node {
    const node = this.nodes.get(normalize(path));

    if (node === undefined) {
      throw fsError("ENOENT", path);
    }

    return node;
  }

  async readFile(path: string, options?: string | { encoding?: string }) {
    const node = this.node(path);

    if (node.kind !== "file") {
      throw fsError("EISDIR", path);
    }

    const encoding = typeof options === "string" ? options : options?.encoding;

    return encoding === undefined ? node.data : new TextDecoder().decode(node.data);
  }

  async writeFile(path: string, data: Uint8Array | string) {
    const target = normalize(path);

    if (this.nodes.get(parentOf(target))?.kind !== "dir") {
      throw fsError("ENOENT", path);
    }

    this.nodes.set(target, {
      kind: "file",
      data: typeof data === "string" ? new TextEncoder().encode(data) : data,
    });
  }

  async mkdir(path: string) {
    const target = normalize(path);

    if (this.nodes.has(target)) {
      throw fsError("EEXIST", path);
    }

    if (this.nodes.get(parentOf(target))?.kind !== "dir") {
      throw fsError("ENOENT", path);
    }

    this.nodes.set(target, { kind: "dir" });
  }

  async rmdir(path: string) {
    const target = normalize(path);

    if (this.node(target).kind !== "dir") {
      throw fsError("ENOTDIR", path);
    }

    if ((await this.readdir(target)).length > 0) {
      throw fsError("ENOTEMPTY", path);
    }

    this.nodes.delete(target);
  }

  async unlink(path: string) {
    const target = normalize(path);

    if (this.node(target).kind !== "file") {
      throw fsError("EISDIR", path);
    }

    this.nodes.delete(target);
  }

  async readdir(path: string) {
    const target = normalize(path);

    if (this.node(target).kind !== "dir") {
      throw fsError("ENOTDIR", path);
    }

    const prefix = target === "/" ? "/" : `${target}/`;

    return [...this.nodes.keys()]
      .flatMap((key) => {
        const name = key.slice(prefix.length);

        return key.startsWith(prefix) && name !== "" && !name.includes("/") ? [name] : [];
      })
      .sort();
  }

  async stat(path: string) {
    return stats(this.node(path));
  }

  async lstat(path: string) {
    return stats(this.node(path));
  }

  async readlink(path: string): Promise<string> {
    throw fsError("ENOENT", path);
  }

  async symlink(_target: string, path: string): Promise<void> {
    throw fsError("ENOTSUP", path);
  }
}
