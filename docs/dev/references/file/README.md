---
description: FileManager, cleanup, observation, file intake and directory query references
sources:
  - src/main/services/file
  - src/main/ipc/handlers/file.ts
  - src/shared/data/types/file.ts
---

# File Reference

The file domain covers persistent managed entries, filesystem-backed IPC, file observation,
background cleanup and file intake. Start with the module
architecture for ownership and transport selection; use the narrower documents for implementation
contracts.

| Document | What it covers |
|---|---|
| [File Module Architecture](./architecture.md) | Ownership, current shared types, DataApi/IpcApi split, legacy preload surface, and business references |
| [FileManager Architecture](./file-manager-architecture.md) | Storage, entry lifecycle, atomic writes, external liveness, watcher, caches, and orphan sweeps |
| [File Observation](./file-observation.md) | Native scope ownership, independent file subscriptions, invalidation and recovery |
| [File observation and directory trees](./directory-tree.md) | Current observation API and historical directory mirror |
| [File Entry Cleanup](./file-entry-cleanup.md) | Policy-based scan that reclaims old unreferenced automatic entries |
| [Upload Integrity](./upload-integrity.md) | Local file intake and historical mobile upload protocol |
| [Directory listings and file search](./fuzzy-search.md) | Filesystem MCP queries and historical fuzzy ranking |
