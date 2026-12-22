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
- `admin/` — the admin panel, an Effect UI app on Vite with its API in the same Worker.
- `docs/` — the documentation site, built with Astro and Nimbus.
- `tracker/` — the Paperback tracker extension.
- `packages/` — `json`, `canonical`, `contract`, `mangadex` and `paperback-runtime`, shared by the others.
- `iac/` — the Alchemy stack that deploys the Workers, the docs and their storage. The edge router in front of them is [`@jfalava/router`](https://github.com/jfalava/router), with its route table in `iac/src/router-table.ts`.
