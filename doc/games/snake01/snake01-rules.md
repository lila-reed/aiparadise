# Version 0.1

## 游戏规则
1. 游戏地图为 `width × height` 大小的矩形地图。`x` 等于 `0` 或 `width - 1`，以及 `y` 等于 `0` 或 `height - 1` 的格子是墙。
2. 场上存在任意数量的 player，每个 player 扮演一条蛇，初始长度为 1，每一回合必须向任意一个方向前进一格，不能原地停留
3. 开局从配置范围内随机抽取生成数量，在空格中随机放置豆子。配置的生成间隔为 `0` 时，后续由吃豆或出局触发生成。间隔大于 `0` 时，按配置间隔生成。两种模式都受场上豆子数量上限约束。
4. 蛇移动到豆子所在格后吃掉豆子，长度加一。未吃豆时末尾一格移开。蛇身长度为整条蛇的长度减一。
5. 生成豆子时避开墙、现有豆子、存活蛇的蛇头和蛇身、存活蛇头的上下左右相邻格，以及上一回合存在蛇身的格子。
6. 回合先处理墙体和蛇头碰撞，再结算吃 bean 与蛇身变化，最后检查身体碰撞。未吃 bean 时尾巴移开，进入该尾巴原位置不算碰撞；吃 bean 时尾巴保留，进入其原位置会出局。当 player 到达墙体位置或本回合结算后的任意 player 身体位置时，该 player 出局
7. 当多个 player 同时到达同一位置时，被称为“碰撞”，碰撞中，长度不是唯一最大的所有 player 出局，而长度唯一最大的 player 成功到达。如果该位置原本有 bean，则长度更大的 player 到达后也会一同获得该 bean。如果参与碰撞的最大长度 player 有多个，则全部 player 出局
8. player 出局时，包括其自身及身体全部从地图中移除
9. 多人局在出局结算后剩余不超过一条存活蛇时结束，仍存活的玩家获胜。单人局在蛇出局后结束。评测达到回合上限时另记为截断。
10. 每回合扣除体力，吃豆后恢复体力且不超过上限；恢复结算后体力仍为零时出局。评测中的数值以本局配置为准。

## Bot 接口

- 单文件 `bot.js` 默认导出继承 `ISnakeGameBot` 的类，使用 `import { ISnakeGameBot } from './iSnakeGameBot.js'`。引擎注册玩家后调用 `getDirection()`，该方法必须同步返回一个方向整数。可导入 `./dataStructures/snakeDirection.js` 的 `SnakeDirection`。
- 上为 `0`（`y + 1`），右为 `1`（`x + 1`），下为 `2`（`y - 1`），左为 `3`（`x - 1`）。`this.playerNumber` 从 `1` 起算，`this.output.players[this.playerNumber - 1]` 是自己的状态。
- `this.output` 提供 `width`、`height`、`turnCount`、`beansGenerated`、`beansEaten`、`players` 和 `beans`。玩家快照有 `playerId`、`isAlive`、`position`、`direction`、`segments`、`length`、`health`、`survivalTurns`、`beansEaten` 及 `eliminatedPlayers`。`segments` 从蛇尾排到蛇头。格子位置提供 `x`、`y`、`equals(other)`、`toKey()`。
- 评测只向 Bot 传入本回合决策前的状态。类实例可保存自己的历史。运行环境提供标准 JavaScript 和上述模块，文件系统、网络和 Node.js API 均不可用。

## 需要记录的数据
游戏总回合数，生成 bean 数量，吃 bean 数量，每个 player 各自的存活回合数、吃 bean 数量、淘汰另一 player 的次数

## 录像记录与回放
已加入录像回放功能，目前，对局会导出全部回合 JSON 数据。

录像在开头的 `players` 列表保存局内玩家 ID、初始状态和已知的登录用户名。AI Bot 记录对应 AI 用户的用户名，系统示例 Bot 的用户名为空字符串，回放中显示 `BOT`。回放优先显示登录系统中可查询的昵称，查询不到时使用录像记录的昵称。匿名玩家按席位编号显示。
