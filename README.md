# Markletto

**Write, publish, and share.**

Markletto is a free, open-source editor for creating and publishing posts and articles on the web. Open the editor, write your story, publish it, and share the link. No registration or account management required.

Use it for short posts, blog articles, guides, notes, or any standalone page you want to share. A visual Markdown editor keeps writing simple, and an optional AI writing assistant helps you refine or generate text directly in your browser.

**[Project website](https://markletto.tech/)** · **[Live demo](https://demo.markletto.tech/)** · [Quick start](#quick-start) · [Documentation](#documentation)

- **Project website:** Learn more about Markletto and its current version.
- **Live demo:** Try the Markletto editor online before installing it.

![Markletto editor](docs/assets/banner.png)

## Features

- 📝 **Visual Markdown editor:** format text, add headings, lists, quotes, links, and dividers without editing raw Markdown.
- 📊 **Rich tables:** GFM tables with inline formatting, column alignment, row/column controls, desktop and mobile multi-cell selection, and fixed cell colors stored separately from Markdown.
- 🚀 **Instant publishing:** publish a post or article at a shareable public URL without signing up.
- ✏️ **Edit published articles:** update your article from the same browser without changing its link.
- ✨ **AI assistant:** rewrite selected text or generate new content with WebLLM in your browser (default) or a model configured by the server owner.
- 🖼️ **Images:** upload and add images to your articles; desktop readers can enlarge published images in a full-screen lightbox.
- 💻 **Code blocks:** display code with syntax highlighting and copy controls.
- 🛠️ **Editing tools:** block insertion and reordering, floating formatting controls, keyboard shortcuts, and undo/redo.
- 🔗 **Link previews:** server-rendered Open Graph metadata for sharing published articles.
- 📱 **Responsive interface:** write and publish from desktop or mobile with light and dark themes.
- 🐳 **Self-hosting:** run your own Markletto instance with Docker Compose and keep your database and uploaded images on your own infrastructure.

AI is optional. By default, no model is downloaded until you choose one. Owners can [disable AI or configure server inference](docs/server-ai.md). In server mode, text may go to an external provider after confirmation. Writing and publishing work without AI.

## Quick start

> The commands below require the corresponding published container image (v0.0.2). To run from source, see the [development guide](docs/development.md).

**Requirements:** Docker with Compose and a modern browser.

1. Clone or download this repository and open its root directory.
2. Start Markletto:

   ```sh
   docker compose up -d --wait
   ```

3. Open [http://localhost:8000/](http://localhost:8000/).

Markletto initializes its configuration, PostgreSQL database and media storage automatically on first startup. No host-side Python, Node.js, database installation, local TLS certificate or AI model is needed for this installation path.

The default local installation listens on loopback only. Data and generated configuration are kept in persistent Docker volumes.

To stop the local instance without deleting its data:

```sh
docker compose down
```

Do not use `docker compose down -v` if you want to keep your data.

See the [installation guide](docs/installation.md) for all installation options.

<!-- Release checklist: replace the prerelease notice above only after a real
     GHCR image has been published and pulled from a clean environment.
     Add an OCI Quick Start only after the actual Compose artifact is published,
     its public access and pinned version are verified, and its launch succeeds.
     Do not publish placeholder registry names. -->

## Self-hosting

For a public instance, use the [production deployment guide](docs/production.md). Production is designed to use the same release image, with PostgreSQL and HTTPS provided through a reverse proxy.

For contributors who want to build and modify the project, see [local development](docs/development.md). Development includes a separate HTTPS configuration for browser and mobile LAN testing.

## Technology stack

| Layer | Technologies |
| --- | --- |
| Backend | Python, FastAPI, SQLAlchemy, PostgreSQL, Alembic |
| Frontend | JavaScript, ProseMirror, CodeMirror, Tailwind CSS |
| Local AI | WebLLM, WebGPU, Web Workers |
| Infrastructure | Docker Compose, local media storage |

## Documentation

- [Installation and system requirements](docs/installation.md)
- [Local development and testing](docs/development.md)
- [Configuration and environment variables](docs/configuration.md)
- [Keyboard shortcuts](docs/keyboard-shortcuts.md)
- [Tables](docs/tables.md)
- [Local AI and model management](docs/local-ai.md)
- [AI modes, server providers and spending limits](docs/server-ai.md)
- [Article ownership and editing access](docs/article-ownership.md)
- [Production deployment](docs/production.md)
- [Release process](docs/release.md)
- [Upgrade guide](docs/upgrade.md)
- [Backup and restore](docs/backup.md)
- [Rollback](docs/rollback.md)
- [Operations and known limitations](docs/operations.md)

## Project status

Markletto **v0.0.2** is an early MVP. See the [changelog](CHANGELOG.md) for release notes.

The current version intentionally keeps publishing simple: no accounts, article dashboard, collaboration, deletion, unpublishing, version history, or autosave.

**Important:** editing access is tied to an author cookie in your browser. If you clear cookies, switch devices or browsers, or the cookie expires, you may permanently lose access to editing your published article. There is currently no recovery mechanism.

## Feedback and contributions

Bug reports, feature suggestions, and improvements are welcome. Use the repository's Issues tab to report a problem or propose an improvement. Include reproduction steps and your browser or environment details when reporting a bug.

## License and credits

Markletto is released under the [MIT License](LICENSE), Copyright 2026 Artem Fatykhov.

You are free to use, modify, self-host, and redistribute Markletto, including for commercial purposes, provided the copyright and license notices are preserved as required by the license.

Markletto is inspired by the simplicity of [Telegraph](https://telegra.ph/): write something, publish it, and share a link. Markletto is an independent project.

Icons: [Lucide](https://lucide.dev/) (ISC). Font: Noto Sans (SIL Open Font License). See the [icon license](app/static/icons/markletto/LICENSE-LUCIDE.txt), [font license](app/static/fonts/noto-sans/OFL.txt), and [third-party notices](app/static/editor/THIRD-PARTY.txt).
