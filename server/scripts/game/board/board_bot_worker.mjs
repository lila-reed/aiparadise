import { parentPort, workerData } from 'node:worker_threads';
import { chooseBoardMove } from '../../../resources/scripts/common/games/board/board_bot.js';

// 仅接收裁判签发的公开局面和配置内的档位，计算后退出。
const { variant, position, level } = workerData;
parentPort.postMessage(chooseBoardMove(variant, position, level));
