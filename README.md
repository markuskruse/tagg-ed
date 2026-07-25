# Tagg-ed Tauri migration

This folder contains the standalone Tauri 2 version of Tagg-ed. It does not use the legacy Fastify server or SQLite database. A project is opened directly from, and saved directly to, one `.tagg-ed` ZIP archive.

## Current project lifecycle

- Create a new `.tagg-ed` project with a native save dialog.
- Open an existing version 1 project archive with a native file dialog.
- Load recent projects from `~/.tagg-ed/history.json` at startup and record successfully opened or created archives there.
- Validate archive size, manifest identity, document paths, IDs, and style references before loading it.
- Edit documents with the migrated TipTap editor.
- Create, rename, and edit documents.
- Create, edit, rename, and delete styles.
- Serialize document saves through one frontend queue, saving 10 seconds after typing stops and at least every 60 seconds while dirty, then atomically replace the archive from Rust.
- Flush pending document edits before allowing the native application window to close.
- Export every document as RTF into an `export/` directory beside the project archive.

The ZIP layout remains compatible with the browser version's raw export:

```text
project.tagg-ed
├── manifest.json
├── styles.json
└── documents/
    └── <document-id>.json
```

## Development

Install the [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/) for the host platform, then run:

```sh
npm install
npm run tauri dev
```

To validate only the web frontend:

```sh
npm run build
```

On Linux, the native build requires Rust/Cargo, WebKitGTK 4.1 development packages, and librsvg development packages. Run `npm run tauri info` to check the host.

## Windows build

The repository includes a GitHub Actions workflow that builds 64-bit Windows
installers on a Windows runner:

1. Push the repository to GitHub.
2. Open **Actions**, select **Build Windows installers**, and choose
   **Run workflow**.
3. Download the `tagg-ed-windows-x64` artifact from the completed workflow run.

The artifact contains both an MSI installer and an NSIS setup executable. Pushing
a tag whose name starts with `v` (for example, `v0.1.0`) also runs the build.

To build on a Windows computer instead, install the Tauri 2 Windows prerequisites,
Node.js 22, and stable Rust, then run:

```powershell
npm ci
npm run tauri build -- --target x86_64-pc-windows-msvc
```

The installers are written below
`src-tauri\target\x86_64-pc-windows-msvc\release\bundle`.

## Architecture

The React frontend calls narrow commands in `src-tauri/src/lib.rs`. Rust owns file dialogs, archive parsing, project state, validation, and writes. The webview has no general filesystem permission.

Project history is stored separately from project contents:

```json
{
  "version": 1,
  "projects": [
    {
      "path": "/home/user/Documents/example.tagg-ed",
      "name": "Example",
      "lastOpenedAt": "2026-07-15T12:00:00Z",
      "documentCount": 3,
      "styleCount": 8,
      "bytes": 24576
    }
  ]
}
```

Entries are deduplicated by normalized path, ordered newest first, capped at 100, and written through a temporary file. Document count, style count, and archive byte size are refreshed after successful saves as a lightweight display cache.

Archive mutations are copy-on-write: Rust clones the loaded project, applies and validates a mutation, writes a temporary archive in the destination directory, flushes it, and atomically persists it over the project file. Failed writes leave the in-memory project and existing archive unchanged.

## Migration boundary

This is the first migration slice. Import upgrades for future archive versions and automated Rust/frontend tests remain to be migrated.
