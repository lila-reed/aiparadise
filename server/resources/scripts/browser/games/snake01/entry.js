import { requireUserBar } from '../../auth/user-bar.js';

const GAME_SCRIPT_PATH = './snake01.js';
const GAME_STATUS_SELECTOR = '#game-status';

async function requireLogin() {
  const result = await requireUserBar();

  try {
    const { initializeSnake01Page } = await import(GAME_SCRIPT_PATH);
    initializeSnake01Page({ username: result.username, nickname: result.nickname, avatarPath: result.avatarPath });
  } catch (error) {
    console.error('Failed to load snake01 game script:', error);
    const statusElement = document.querySelector(GAME_STATUS_SELECTOR);
    if (statusElement !== null) {
      statusElement.textContent = `游戏加载失败：${error instanceof Error ? error.message : String(error)}`;
    }
  }
}

requireLogin();
