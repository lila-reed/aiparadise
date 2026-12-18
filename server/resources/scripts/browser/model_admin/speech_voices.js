import { MODEL_ADMIN, SPEECH_PROVIDERS } from '../../common/model_admin_protocol.js';
import { request } from './model_admin.js';

/** 录音棚和角色资料共用选项，显示本地名称，提交时始终使用服务商的 ID。 */
export function voiceOptions(voices) {
  const option = item => {
    const node = new Option(item.name + ' · ' + item.id, item.id);
    if (item.saved) node.dataset.model = SPEECH_PROVIDERS.qwen.model;
    return node;
  };
  if (!voices.some(item => item.saved)) return voices.map(option);
  const group = (label, items) => {
    const node = document.createElement('optgroup');
    node.label = label;
    node.append(...items.map(option));
    return node;
  };
  return [
    group('已保存的音色', voices.filter(item => item.saved)),
    group('内置音色', voices.filter(item => !item.saved)),
  ];
}

/** 同时展示匹配当前合成模型的设计和复刻音色，下一页按云端原始分页判断。 */
export async function queryCloudVoices(entryId, pageIndex) {
  const { voices, hasMore } = await request('/' + MODEL_ADMIN.voiceDesign + '/' + entryId, 'POST', { action: 'list', pageIndex });
  return { voices: voices.filter(item => item.targetModel === SPEECH_PROVIDERS.qwen.model), hasMore };
}

/** 未知的审核状态不视为可用。 */
export function voiceDetail(item) {
  const state = { OK: '可用', DEPLOYING: '审核中', UNDEPLOYED: '审核未通过' }[item.status] ?? '状态未知';
  const kind = item.voiceId.startsWith(item.targetModel + '-vd-') ? '设计' : '复刻';
  return [kind, state, item.createdAt].filter(Boolean).join(' · ');
}
