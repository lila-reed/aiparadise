import { mastra_test } from './test/mastra_test.js';
import { initializeSqliteManager, getSqliteManager } from '../lilanode/server/scripts/sqlite/sqlite_manager.js';
import { EUserRole } from '../lilanode/server/scripts/sqlite/user.data.js';
import { LLMConfig } from '../lilanode/server/scripts/llm_apis/config.js';

const TEST_PROVIDER = 'deepseek';

/** 仅为独立冒烟测试创建临时密钥，不访问网站数据库。 */
async function run(): Promise<void> {
  const key = process.env.AGENT_MATCH_TEST_KEY;
  if (!key) throw new Error('真实请求需要为临时测试库提供 AGENT_MATCH_TEST_KEY');
  const provider = (await LLMConfig.load()).getProvider(TEST_PROVIDER);
  initializeSqliteManager(':memory:');
  const db = getSqliteManager();
  try {
    const admin = db.createUser('test-admin', EUserRole.SuperAdministrator);
    db.models.addKey(TEST_PROVIDER, key, admin.id);
    await mastra_test(TEST_PROVIDER, provider.definition.default_model);
  } finally {
    db.close();
  }
}

run().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : '测试失败');
  process.exitCode = 1;
});
