# Snake01 JavaScript Core

跨阶段参赛、复盘和挑战历史对手见[多阶段编程赛](../../ai/agent-draft/arena.md)。Agent 可查阅[混战战术手册](arena_guide.md)。

Snake01 的 JavaScript 实现使用原生 ECMAScript Modules，不依赖 Unity、Node.js 专属 API 或第三方包。相同的模块可由现代浏览器和 Node.js 导入；ES module 本身启用严格模式，各模块只通过显式导出和导入共享类型。

现有 C# Core 保留在 `Assets/GameCores/Snake01`，本目录是功能对应的 JavaScript 实现。由于 Unity 不会直接执行这些 ES modules，本实现可独立用于浏览器宿主、Node.js 工具和测试。

## 目录职责

- `dataStructures`：配置、坐标、方向、玩家快照、回合记录和录像数据集。
- `events`：游戏开始、豆子生成、吃豆、玩家出局和游戏结束通知。
- `rules`：规则契约、移动候选、判定上下文和 Snake01 默认规则。
- `beanGeneration`：豆子生成契约、随机生成器和状态更新服务。
- `runtime`：状态管理、输入验证、事件分发、回合处理、历史和录像校验。
- `index.js`：公开模块入口。
- `test`：使用 Node.js 内建测试运行器的行为测试。

游戏输入、输出、Bot、规则集、豆子生成器和 JSON 序列化器均以 class 契约表示。`SnakeGameInput` 按目标玩家位置注册到 `SnakeGame`；任意数量的 `SnakeGameOutput` 可直接注册到 `SnakeGame` 读取只读状态与订阅事件；`SnakeGameBotContainer` 继承 `SnakeGameInput`，并将一个 `ISnakeGameBot` 与自己的 `SnakeGameOutput` 绑定。Bot 只通过容器注册时接收的 1 起始玩家编号和只读输出对象进行决策。`SnakeGameBotExample` 展示了基于玩家快照避开墙和蛇身、并优先接近豆子的基本算法。

## 使用示例

```js
import {
  GridPosition,
  NativeJsonSerializer,
  RandomBeanGenerator,
  SnakeDirection,
  SnakeGame,
  SnakeGameConfiguration,
  SnakeGameInput,
  SnakeGameOutput,
  SnakePlayerDefinition,
  SnakeReplayDataset,
  SnakeReplayEventType
} from "./index.js";

class HumanInput extends SnakeGameInput {
  getDirection(playerId, currentDirection) {
    return currentDirection;
  }
}

const configuration = new SnakeGameConfiguration();
configuration.width = 20;
configuration.height = 15;
configuration.minimumBeansPerGeneration = 1;
configuration.maximumBeansPerGeneration = 3;
configuration.beanGenerationIntervalTurns = 5;
configuration.beanGenerationMaxLimit = 10;
configuration.maximumHealth = 100;
configuration.beanHealthRestore = 10;
configuration.healthCostPerTurn = 1;
configuration.players = [
  new SnakePlayerDefinition(
    "player-1",
    new GridPosition(5, 5),
    SnakeDirection.right
  )
];

const game = new SnakeGame(configuration, null, new RandomBeanGenerator(42));
const output = new SnakeGameOutput();
game.registerOutput(output);
game.registerInput("player-1", new HumanInput());
output.subscribe(SnakeReplayEventType.gameStarted, (event) => {
  console.log(`游戏已启动，棋盘大小：${event.width}x${event.height}`);
});
game.start();
game.advanceTurn();

const serializer = new NativeJsonSerializer();
const json = game.exportReplayDataset().toJson(serializer);
const dataset = SnakeReplayDataset.fromJson(json, serializer);
const replay = SnakeGame.createReplay(dataset);
replay.start();
replay.advanceTurn();
```

每名玩家开局生命值等于 `maximumHealth`。每回合结算时扣除 `healthCostPerTurn`，吃到豆子后回复 `beanHealthRestore`，生命值不会超过最大值；生命值降至 0 时玩家出局。录像数据会记录生命值配置和逐回合玩家生命值。

`advanceTurn` 在普通模式中会向每个存活玩家已注册的 `SnakeGameInput` 请求方向；回放模式无需注册输入，逐回合恢复录像快照，并按原顺序重新发布生命周期事件。

浏览器页面在对局结束后可导出完整录像 JSON；在开始游戏前可载入已结束对局的 JSON 文件进行回放。录像包含开局配置、初始豆子、逐回合玩家方向与位置结果、豆子位置快照及生成事件。结尾的 `importantEvents` 列表是面向阅读的事件摘要，不参与回放校验；吃豆、淘汰和游戏结束事件仍由 `SnakeGameOutput` 在回放时按原回合重新派发。

重要事件包括吃豆坐标和实际生命值回复、玩家淘汰原因、以及游戏结束时的胜者，并记录发生回合。浏览器页面会将这些事件追加显示在右侧的滚动记录框中。

## 验证

在仓库根目录运行：

```sh
node.exe --test server/resources/scripts/common/games/snake01/test/snakeGame.test.js
```

测试使用 Node.js 内建的 `node:test`，无需安装依赖。测试覆盖移动、豆子生成与增长、墙体和身体碰撞、同格碰撞以及录像序列化与回放。
