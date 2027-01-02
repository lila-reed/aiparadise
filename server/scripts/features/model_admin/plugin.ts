import { ADMIN_PLUGIN } from '../../../resources/scripts/common/portal.js';
import type { Plugin } from '../../platform/plugin_host.js';
import { MODEL_ADMIN } from '../../../resources/scripts/common/model_admin_protocol.js';

/** 仅向启用语音的业务提供服务方法，凭据留在连接管理模块。 */
export function gameSpeech() {
  const { listGameASR, transcribeGameAudio }: typeof import('./asr_admin.js') = require('./asr_admin.ts');
  const { hasGameVoice, synthesizeGameVoice }: typeof import('./speech_admin.js') = require('./speech_admin.ts');
  return { listGameASR, transcribeGameAudio, hasGameVoice, synthesizeGameVoice };
}

/** 管理员配置、搜索与模型连接探测。 */
export const MODEL_ADMIN_PLUGIN: Plugin = {
  id: ADMIN_PLUGIN.models,
  needs: 'models',
  resource(path) {
    return path === 'html/ai_settings.html' ? { adminOnly: true } : undefined;
  },
  http: {
    root: MODEL_ADMIN.root,
    create({ models }) {
      const { ModelAdmin }: typeof import('./model_admin.js') = require('./model_admin.ts');
      return new ModelAdmin(models());
    },
  },
};
