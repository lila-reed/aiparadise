/** 账户栏、资料页与管理列表使用相同的头像和角色名称。 */
export const DEFAULT_AVATAR_PATH = '/image/auth/head.png';
export const AI_AGENT_ROLE = 'ai_agent';
export const ROLE_NAMES = Object.freeze({
  super_administrator: '超级管理员',
  ordinary_user: '普通用户',
  [AI_AGENT_ROLE]: 'AI Agent',
  bot: 'Bot',
  other: '其他',
});
