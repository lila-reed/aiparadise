# AI Paradise

AI Paradise hosts browser games, multiplayer rooms, an AI chat interface, programming competitions, and a local bill analysis tool.

The [lilanode Git submodule](server/lilanode/README.md) provides model access, agent runtimes, SQLite storage, and logging.

## Getting started

Install Git, Node.js 26 and npm. Run the following commands from the repository root.

```sh
node scripts/initialize_workspace.cjs
node server/scripts/main.js
```

Alternatively, run `start.bat` or `bash start.sh` to prepare missing dependencies and start the server. No environment variables are required. Administrators can save API keys by provider in AI Settings → Model Connections.

Open the URL printed after `SERVER_READY`. The default port is 3000. Use the administrator panel to stop the server.

## Configuration and checks

[Server settings](server/config/main.json) include a `disabledPlugins` array. All built-in plugins are enabled by default. Restart after changing this list. See the [plugin catalog and examples](doc/platform/architecture.md) for details.

Run `node scripts/check_project.cjs` for local link checks, module checks, TypeScript validation, and offline tests. No game session or model credentials are required. Only `*.test.js` and `*.test.ts` files run automatically. Manual `*_live.*` scripts can contact external services and incur charges.

[中文介绍](README.md) · [Documentation](doc/README.md) · [Contributing](AGENTS.md)
