# Manifold

An experimental canonical manga registry and [Paperback](https://paperback.moe/)
tracker. Manifold keeps identity, provider links, list state, and progress in one
place while the native MangaDex extension owns reading and chapter updates.

> [!WARNING]
> This is **very** experimental and requires your own [infrastructure](https://manifold.jfa.dev/architecture/).

## License

Manifold-authored code is licensed under the [MIT License](./LICENSE-MIT).
The Inkdex-derived MangaDex, AniList, and tracker components remain
under [GPL-3.0-or-later](./LICENSE). See [ATTRIBUTIONS.md](./ATTRIBUTIONS.md)
for the exact scope and provider-content and dependency notices.

## Repository

This repository is a monorepo:

- `cli/` — the `manifold` CLI, compiled with Bun for each platform.
- `api/` — the registry API Worker and its Durable Object.
- `admin/` — the admin panel, built with TanStack Start on Vite.
- `router/` — the edge router in front of the API, the admin panel and the docs.
- `docs/` — the documentation site, built with Astro and Nimbus.
- `tracker/` — the Paperback tracker extension.
- `packages/` — `json`, `canonical`, `contract`, `mangadex` and `paperback-runtime`, shared by the others.
- `iac/` — the Alchemy stack that deploys the Workers, the docs and their storage.

## Scripts

Every package defines the same verbs, and the root runs each one in every workspace with `bun run --workspaces`. Reach one package with `--cwd`, for example `bun run --cwd cli test`.

| Script                                | Writes files             | What it does                                                                                                                                                                                       |
| ------------------------------------- | ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bun run check`                       | no                       | The gate: `build:types`, then `lint`, `format:check`, `typecheck` and `test` in every package, then `oxfmt --check` on the root's own files, `lint-directives:check` and `licenses:check`.         |
| `bun run fix`                         | yes                      | `lint:fix`, then `format`.                                                                                                                                                                         |
| `bun run lint` / `lint:fix`           | no / yes                 | `oxlint --type-aware --type-check`, after `build:types`.                                                                                                                                           |
| `bun run format` / `format:check`     | yes / no                 | `oxfmt`, plus Prettier on `docs/src`.                                                                                                                                                              |
| `bun run typecheck`                   | no                       | `build:types`, then `effect-tsgo tsrs --noEmit` in every package: TypeScript and Effect diagnostics in one pass, tests included. The policy is in `tsconfig.base.json`.                            |
| `bun run test`                        | no                       | Each package's suite, run once, with vitest.                                                                                                                                                       |
| `bun run build:types`                 | `dist/`, `*.tsbuildinfo` | `effect-tsgo tsrs -b tsconfig.json`: emits the declarations the project references read.                                                                                                           |
| `bun run lint-directives:check`       | no                       | `scripts/check-lint-directives.ts`: fails on disable comments that name a strict rule or no rule, and on TypeScript suppressions.                                                                  |
| `bun run licenses:check`              | no                       | `reuse lint` with REUSE 6.2.0, through `uvx`, `pipx run` or `reuse` on `PATH` (`scripts/check-licenses.ts`).                                                                                       |
| `bun run plan` / `deploy` / `destroy` | `api/catalog-assets/`    | Alchemy against the `live_unknown` stage, from `iac/`. `plan` and `deploy` stage the Paperback catalog first, for the channel in `ENV` (process env or `iac/.env`).                                |
| `bun run ci:deploy`                   | `api/catalog-assets/`    | The non-interactive deploy (`--yes`) with `ENV=manifold-stable`.                                                                                                                                   |
| `bun run ci:build`                    | no                       | What the Workers Builds `stable` trigger runs before `ci:deploy`: `bun run check`.                                                                                                                 |
| `bun run dev`                         | no                       | `alchemy dev` from `iac/`.                                                                                                                                                                         |
| `bun run --cwd cli build:<target>`    | `cli/dist/`              | The release binary for one target: `darwin-arm64`, `linux-x64`, `linux-arm64` or `windows-x64`. `build:darwin-arm64` also signs it. `build:all` builds every target; `build` builds for this host. |
| `bun run --cwd cli archive <target>`  | `cli/dist/release/`      | `manifold-cli-<target>.zip` with the binary, license texts and third-party notices, and its `.sha256`.                                                                                             |

`bun install` runs `prepare`, which patches tsrs and oxlint with the Effect builds (`effect-tsgo patch --no-typescript --tsrs --oxlint`). Bun is pinned once, in `packageManager`, and tool versions are pinned in the root `catalogs`. Bump `@effect/tsgo`, `tsrs` and `oxlint` together: `prepare` fails the install on a tsrs or oxlint version that `@effect/tsgo` does not support.

## CI and releases

GitHub Actions runs the check, and Cloudflare Workers Builds only deploys, so no Cloudflare API token lives in GitHub secrets.

- `.github/workflows/ci.yml` triggers on every push to any branch and on every pull request. Its first job, `changes`, uses `dorny/paths-filter` to decide whether the change touches code. Every path counts as code except `**/AGENTS.md`, `**/CLAUDE.md`, the root `LICENSE*` files, `.agents/**`, `.zed/**` and `.vscode/**`. README files and `.github/dependabot.yml` count as code, because `bun run check` formats them with `oxfmt --check`. When there's code, the `check` job runs `bun run check`; otherwise it is skipped. The `main` and `stable` rulesets require `check` (shown as `CI / check`), and a skipped `check` satisfies them. If `changes` fails, `check` runs anyway.
- Workers Builds on the `manifold-router` Worker has one trigger, for `stable`. Its settings live in the Cloudflare dashboard, so they are recorded here. There is no trigger for other branches.

| Setting           | Production trigger                                                                                                                                                                                                                                           |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Branches          | `stable`                                                                                                                                                                                                                                                     |
| Root directory    | `/`                                                                                                                                                                                                                                                          |
| Build command     | `bun run ci:build`: `bun run check` again, just before deploying                                                                                                                                                                                             |
| Deploy command    | `bun run ci:deploy`, which stages the `manifold-stable` catalog and deploys stage `live_unknown`                                                                                                                                                             |
| Build watch paths | include `*`; exclude `*AGENTS.md`, `*CLAUDE.md`, `.agents/*`, `.zed/*`, `.vscode/*`. That is the list `ci.yml` skips, minus the root `LICENSE` files: `ci:deploy` copies `LICENSE` and `LICENSE-MIT` into the catalog, so a change to them must still deploy |
| Build cache       | on                                                                                                                                                                                                                                                           |
| Build variables   | none: `ci:deploy` sets `ENV`, and Bun comes from `packageManager`                                                                                                                                                                                            |

Deploying is a merge from `main` into `stable`. `.github/workflows/manifold-cli-release.yml` publishes the CLI when a `v<version>` tag matching `cli/package.json` is pushed: it runs `bun run check`, builds and signs each target with `bun run --cwd cli build:<target>`, packages it with `bun run --cwd cli archive <target>`, and attaches each `manifold-cli-<target>.zip` and its `.sha256` to a GitHub release. Releases up to 0.6.1 are tagged `cli-v<version>`; those tags stay, and `manifold upgrade` reads both prefixes and picks the highest version. The first `v<version>` release also publishes a `cli-v<version>` bridge with the same assets and checksums, not marked Latest, so CLIs up to 0.6.1, whose `upgrade` only finds `cli-v` releases, can reach it. The workflow publishes the bridge only when no other `v<version>` release exists, and on equal versions `upgrade` picks the `v` release. Dependabot keeps the SHA-pinned actions in both workflows current.

## Exceptions to the scripts standard

| Where    | Exception                                                                                                                                                                                                                                                                                                                      | Why                                                                                                                                                                                                                      |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `docs/`  | `typecheck` is `astro check`. `lint` is `lint:oxlint` (`astro sync`, then type-aware oxlint on `src` and `scripts`), `lint:astro` (ESLint) and `lint:docs` (`nimbus-docs lint`). `format` runs Prettier on `src/` and oxfmt on the rest. It keeps its own `typescript` 6 and has no tests; `check` ends with `licenses:check`. | tsrs and oxlint cannot parse `.astro` files, and `@astrojs/check` needs TypeScript 5 or 6. `src/lib/licenses.ts` is generated by `bun run --cwd docs licenses` and compared byte for byte.                               |
| `admin/` | `no-shadow` is off.                                                                                                                                                                                                                                                                                                            | With browser globals, `no-shadow` flags Effect's `Option` and Kumo's `Text`.                                                                                                                                             |
| Root     | `check`, `lint` and `typecheck` start with `build:types`. `check`, `fix`, `format` and `format:check` also run oxfmt on the root's own files.                                                                                                                                                                                  | Packages read each other through project references, which need the emitted declarations (TS6305 on a fresh clone otherwise). Root files belong to no workspace. A package's own `check` assumes `build:types` ran once. |
| Root     | `manifold`, `backup` and `inspect:realm` run one package's or one script's command from the root.                                                                                                                                                                                                                              | `bun run manifold` is how the docs tell people to run the CLI from source; `backup` and `inspect:realm` are operator tools, not verbs.                                                                                   |
| Tests    | Test files and `cli/scripts/` turn off the Effect diagnostics they trip with file-level `/** @effect-diagnostics <rule>:off */` comments.                                                                                                                                                                                      | Tests and build scripts use async functions, JSON and Node builtins on purpose. TypeScript errors still fail `typecheck`.                                                                                                |
| `iac/`   | `plan`, `deploy`, `ci:deploy` and `destroy` use the stage `live_unknown`.                                                                                                                                                                                                                                                      | It is the stage Workers Builds has been deploying, because the build image has no `$USER` and Alchemy defaults to `live_${USER}`. Renaming it would create a second stack.                                               |
| Release  | The workflow passes the macOS signing secrets to `build:darwin-arm64`, and the archive renames the binary to `manifold` (`manifold.exe` on Windows).                                                                                                                                                                           | Signing needs the `MANIFOLD_SIGNING_P12` secrets. `manifold upgrade` downloads those archive and checksum names.                                                                                                         |
