# AI Paradise

AI Paradise hosts browser games, multiplayer rooms, an AI chat interface, programming competitions, and a local bill analysis tool.

Each project includes its own library and configuration in `server/lilanode/`. The game assistant runs independently from `aigameassistant/` on http://127.0.0.1:3100/.

## Getting started

Use Node.js 26 and npm. Windows x64 users can use the bundled Node executable under `tools/node-v26.13.1-win-x64/`. Run the following commands from the repository root.

```sh
node scripts/initialize_workspace.cjs
node server/scripts/main.js
```

Alternatively, run `start.bat` or `bash start.sh` to prepare missing dependencies and start the server. No environment variables are required. Administrators can save API keys by provider in System Settings → Model Connections. The game assistant shares these encrypted keys when using the same SQLite database.

Open the URL printed after `SERVER_READY`. The default port is 3000. Use the administrator panel to stop the server.

## Configuration and checks

[Server settings](server/config/main.json) include a `disabledPlugins` array. All built-in plugins are enabled by default. Restart after changing this list. See the [plugin catalog and examples](doc/platform/architecture.md) for details.

Run `node scripts/check_project.cjs` for local link checks, module checks, TypeScript validation, and offline tests. No game session or model credentials are required.

[中文介绍](README.md) · [Documentation](doc/README.md) · [Contributing](AGENTS.md)
