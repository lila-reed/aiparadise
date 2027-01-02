import { bindTabs } from './manager_tabs.js';
import { bindModelAdmin } from '../model_admin/model_admin.js';
import { bindSearchAdmin } from '../model_admin/search_admin.js';
import { bindSpeechAdmin } from '../model_admin/speech_admin.js';
import { bindASRAdmin } from '../model_admin/asr_admin.js';

bindModelAdmin();
bindSearchAdmin();
bindSpeechAdmin();
bindASRAdmin();
bindTabs();
