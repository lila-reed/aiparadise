import type { Server } from 'node:http';
import { getShutdownLifecycleManager } from '../../lilanode/server/scripts/utility/shutdown_lifecycle_manager.js';
import { getSqliteManager } from '../../lilanode/server/scripts/sqlite/sqlite_manager.js';
import { ACCOUNT_ROOTS } from '../login/routes.js';
import { PluginHost } from './plugin_host.js';
import { pluginCatalog } from './catalog.js';

/** 使用同一个宿主快照生成门户和装配运行实例。 */
export function createHost(disabled: string[] = []) {
  return new PluginHost(pluginCatalog(disabled), disabled, ACCOUNT_ROOTS);
}

/** 按启用插件的声明初始化共享服务。释放时先停插件，再停 Agent，最后关闭数据库。 */
export async function mountApplication(host: PluginHost, server: Server, databaseRoot: string) {
  const lifecycle = getShutdownLifecycleManager();
  lifecycle.registerShutdownHandler(() => getSqliteManager().close());
  const needs = new Set(host.active.map(plugin => plugin.needs).filter(Boolean));
  let models;
  if (needs.size) {
    const { LLMConfig }: typeof import('../../lilanode/server/scripts/llm_apis/config.js') = require('../../lilanode/server/scripts/llm_apis/config.ts');
    models = await LLMConfig.load();
  }
  if (needs.has('agents') || needs.has('gameAgents')) {
    const manager: typeof import('../../lilanode/server/scripts/agent_tools/mastra/agent_manager.js') = require('../../lilanode/server/scripts/agent_tools/mastra/agent_manager.ts');
    await manager.initializeAgentManager({
      storageDirectory: databaseRoot, llmConfig: models, loadGames: needs.has('gameAgents'),
    });
    lifecycle.registerShutdownHandler(() => manager.getAgentManager().stop());
  }
  host.mount(server, models, lifecycle);
}
