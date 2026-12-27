import { chooseBoardMove } from "../../../common/games/board/board_bot.js";

/** 只接收公开状态，不访问页面对象或与房间建立连接。 */
self.onmessage = ({ data }) => {
  const { variant, position, level } = data;
  try { self.postMessage({ move: chooseBoardMove(variant, position, level) }); }
  catch (error) { self.postMessage({ error: error instanceof Error ? error.message : "搜索失败。" }); }
};
