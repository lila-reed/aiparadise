import { ADMIN_PLUGIN } from '../../../resources/scripts/common/portal.js';
import type { Plugin } from '../../platform/plugin_host.js';
import { MODEL_ADMIN } from '../../../resources/scripts/common/model_admin_protocol.js';

/** 管理员配置、搜索与模型连接探测。 */
export const MODEL_ADMIN_PLUGIN: Plugin = {
  id: ADMIN_PLUGIN.models,
  needs: 'models',
  http: {
    root: MODEL_ADMIN.root,
    create({ models }) {
      const { ModelAdmin }: typeof import('./model_admin.js') = require('./model_admin.ts');
      return new ModelAdmin(models());
    },
  },
};
