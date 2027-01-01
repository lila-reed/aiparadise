import { NativeJsonSerializer, SnakeGame, SnakeGameOutput, SnakeEliminationReason, SnakeReplayDataset, SnakeReplayEventType } from "../../../common/games/snake01/index.js";
import { lookupReplayNicknames } from "../../auth/session.js";
import { MAX_REPLAY_PLAYERS } from "../../../common/match_protocol.js";
import { SNAKE01_MATCH } from "../../../common/games/snake01/snake_match_protocol.js";

const BOARD_DISPLAY_LIMIT = 600;
const DEFAULT_MAXIMUM_HEALTH = 100;
const IMAGE_ROOT = "/image/snake01";
const PLAYER_IMAGES = [1, 2, 3, 4, 5, 6, 7, 8, 9];
const BEAN_IMAGES = [1, 2, 3];
const PLAYER_LABEL_SELECTOR = ".player-label";
const REPLAY_BUTTON_TEXT = Object.freeze({ pause: "暂停回放", resume: "继续回放", end: "回放结束" });
const REPLAY_NOT_STARTED = "录像中的对局尚未开始。";
const INITIAL_TURN_COUNT_TEXT = "0";
const INITIAL_BEANS_EATEN_TEXT = "0";
const INITIAL_PLAYER_STATUS_TEXT = "存活";
const INITIAL_PLAYER_LENGTH_TEXT = "1";
const INITIAL_PLAYER_COUNTER_TEXT = "0";
const ELIMINATION_REASON_LABELS = Object.freeze({
  [SnakeEliminationReason.wallCollision]: "撞墙",
  [SnakeEliminationReason.bodyCollision]: "撞到蛇身",
  [SnakeEliminationReason.headCollision]: "头部碰撞",
  [SnakeEliminationReason.healthDepleted]: "生命值耗尽",
  [SnakeEliminationReason.botFailed]: "Bot 执行失败",
  [SnakeEliminationReason.unknown]: "原因不明",
});

/** 棋盘、统计和录像播放控制器。 */
export class SnakeReplayPage {
  /** 读取两种页面共有的回放控件。 */
  constructor() {
    this.playerDisplayNames = new Map();
    this.board = document.querySelector("#game-board");
    this.status = document.querySelector("#game-status");
    this.pauseButton = document.querySelector("#pause-game");
    this.replayButton = document.querySelector("#replay-game");
    this.replayFileInput = document.querySelector("#replay-file");
    this.speedSelect = document.querySelector("#turn-speed");
    this.playerCardList = document.querySelector("#player-cards");
    this.playerCardTemplate = document.querySelector("#player-card-template");
    this.importantEventLog = document.querySelector("#important-event-log");
    this.turnCountElement = document.querySelector("#turn-count");
    this.beansEatenElement = document.querySelector("#beans-eaten");
    this.playerStatusElements = [];
    this.playerLengthElements = [];
    this.playerHealthElements = [];
    this.playerBeansElements = [];
    this.playerTurnsElements = [];
    this.playerEliminationsElements = [];
    this.cells = new Map();
    this.beanImageByPosition = new Map();
    this.game = null;
    this.output = null;
    this.timer = null;
    this.turnIntervalMs = Number(this.speedSelect.value);
    this.hasStarted = false;
    this.isRunning = false;
    this.isReplayMode = false;
    this.renderedItems = new Map();
    this.replayRevision = 0;

    this.pauseButton.addEventListener("click", () => this.togglePause());
    this.replayButton.addEventListener("click", () => this.replayFileInput.click());
    this.replayFileInput.addEventListener("change", () => this.loadReplayFile());
    this.speedSelect.addEventListener("change", () => this.applySpeed());
  }

  /** 可由独立复盘文件提供内嵌图片。 */
  imageUrl(file) { return IMAGE_ROOT + "/" + file; }

  /** 按指定尺寸建立棋盘背景。 */
  createBoard(width, height) {
    if (this.boardWidth === width && this.boardHeight === height) {
      for (const key of this.renderedItems.keys()) this.clearCell(key);
      this.renderedItems.clear();
      return;
    }
    this.boardWidth = width;
    this.boardHeight = height;
    this.cells.clear();
    this.board.replaceChildren();
    this.board.style.gridTemplateColumns = `repeat(${width}, minmax(0, 1fr))`;
    this.board.style.gridTemplateRows = `repeat(${height}, minmax(0, 1fr))`;
    this.board.style.maxWidth = `${Math.min(BOARD_DISPLAY_LIMIT, BOARD_DISPLAY_LIMIT * width / height)}px`;
    this.board.style.aspectRatio = `${width} / ${height}`;
    this.board.setAttribute("aria-label", `${width} 乘 ${height} 贪吃蛇棋盘`);

    this.renderedItems.clear();
    const fragment = document.createDocumentFragment();
    for (let screenRow = 0; screenRow < height; screenRow += 1) {
      const y = height - screenRow - 1;
      for (let x = 0; x < width; x += 1) {
        const cell = document.createElement("div");
        const isWall = x === 0 || y === 0 || x === width - 1 || y === height - 1;
        cell.className = isWall ? "game-cell wall-cell" : "game-cell floor-cell";
        cell.setAttribute("role", "gridcell");
        cell.setAttribute("aria-label", isWall ? "墙" : `空地 ${x}, ${y}`);
        const tile = isWall ? "wall1.png" : `floor${(x + y) % 2 + 1}.png`;
        cell.style.backgroundImage = `url("${this.imageUrl(tile)}")`;
        this.cells.set(`${x},${y}`, cell);
        fragment.append(cell);
      }
    }
    this.board.append(fragment);
  }

  /** 恢复一个被蛇或豆子占用过的格子。 */
  clearCell(key) {
    const cell = this.cells.get(key);
    const [x, y] = key.split(",");
    cell.replaceChildren();
    cell.setAttribute("aria-label", `空地 ${x}, ${y}`);
  }

  /**
   * 按玩家人数创建状态卡片和对应的统计元素引用。
   * @param {number} playerCount 当前玩家人数。
   * @returns {void}
   */
  renderPlayerCards(playerCount) {
    this.playerCardList.replaceChildren();
    this.playerStatusElements = [];
    this.playerLengthElements = [];
    this.playerHealthElements = [];
    this.playerBeansElements = [];
    this.playerTurnsElements = [];
    this.playerEliminationsElements = [];

    for (let index = 0; index < playerCount; index += 1) {
      const fragment = this.playerCardTemplate.content.cloneNode(true);
      const card = fragment.querySelector(".player-card");
      const playerNumber = index + 1;
      card.style.setProperty(
        "--player-color",
        `var(--snake-color-${(index % MAX_REPLAY_PLAYERS) + 1})`
      );
      card.querySelector(PLAYER_LABEL_SELECTOR).textContent = `玩家 ${playerNumber}`;
      card.querySelector(".player-status").id = `player-${playerNumber}-status`;
      card.querySelector('[data-stat="length"]').id = `player-${playerNumber}-length`;
      card.querySelector('[data-stat="health"]').id = `player-${playerNumber}-health`;
      card.querySelector('[data-stat="beans"]').id = `player-${playerNumber}-beans`;
      card.querySelector('[data-stat="turns"]').id = `player-${playerNumber}-turns`;
      card.querySelector('[data-stat="eliminations"]').id =
        `player-${playerNumber}-eliminations`;
      this.playerStatusElements.push(card.querySelector(".player-status"));
      this.playerLengthElements.push(card.querySelector('[data-stat="length"]'));
      this.playerHealthElements.push(card.querySelector('[data-stat="health"]'));
      this.playerBeansElements.push(card.querySelector('[data-stat="beans"]'));
      this.playerTurnsElements.push(card.querySelector('[data-stat="turns"]'));
      this.playerEliminationsElements.push(card.querySelector('[data-stat="eliminations"]'));
      this.playerCardList.append(fragment);
    }
    this.resetStatsDisplay();
  }

  /** 同步玩家卡片和事件日志使用的昵称。 */
  updatePlayerDisplayNames(players = [], nicknames = new Map()) {
    this.playerDisplayNames.clear();
    const labels = this.playerCardList.querySelectorAll(PLAYER_LABEL_SELECTOR);
    for (const [index, label] of labels.entries()) {
      const player = players[index];
      let name = `玩家 ${index + 1}`;
      if (player !== undefined) {
        const isSystemBot = player.username === SNAKE01_MATCH.systemBotUsername
          || (player.username === undefined && player.playerId === SNAKE01_MATCH.baselinePlayerId);
        name = isSystemBot ? SNAKE01_MATCH.systemBotNickname : nicknames.get(player.username) || player.nickname || name;
        this.playerDisplayNames.set(player.playerId, name);
      }
      label.textContent = name;
    }
  }

  /** 恢复初始回合计数和玩家统计。 */
  resetStatsDisplay(maximumHealth = DEFAULT_MAXIMUM_HEALTH) {
    this.turnCountElement.textContent = INITIAL_TURN_COUNT_TEXT;
    this.beansEatenElement.textContent = INITIAL_BEANS_EATEN_TEXT;
    for (let index = 0; index < this.playerStatusElements.length; index += 1) {
      this.playerStatusElements[index].textContent = INITIAL_PLAYER_STATUS_TEXT;
      this.playerLengthElements[index].textContent = INITIAL_PLAYER_LENGTH_TEXT;
      this.playerHealthElements[index].textContent = String(maximumHealth);
      this.playerBeansElements[index].textContent = INITIAL_PLAYER_COUNTER_TEXT;
      this.playerTurnsElements[index].textContent = INITIAL_PLAYER_COUNTER_TEXT;
      this.playerEliminationsElements[index].textContent = INITIAL_PLAYER_COUNTER_TEXT;
    }
  }

  /** 在暂停与继续回放之间切换。 */
  togglePause() {
    if (!this.hasStarted || this.output === null || this.output.isGameOver || this.game.isReplayFinished) {
      return;
    }
    if (this.isRunning) {
      this.stopTimer();
      this.pauseButton.textContent = this.isReplayMode ? REPLAY_BUTTON_TEXT.resume : "继续游戏";
    } else {
      this.startTimer();
      this.pauseButton.textContent = this.isReplayMode ? REPLAY_BUTTON_TEXT.pause : "暂停游戏";
    }
    this.updateStatus();
  }

  /** 按当前速度推进有效的对局。 */
  startTimer() {
    if (this.timer !== null || this.output === null || this.output.isGameOver || this.game.isReplayFinished) {
      return;
    }
    this.isRunning = true;
    this.timer = window.setInterval(() => this.advanceTurn(), this.turnIntervalMs);
  }

  /** 应用新的回合间隔。 */
  applySpeed() {
    this.turnIntervalMs = Number(this.speedSelect.value);
    if (this.isRunning) {
      this.stopTimer();
      this.startTimer();
    }
  }

  /** 暂停回合调度。 */
  stopTimer() {
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
    this.isRunning = false;
  }

  /** 推进并渲染一个回合，结束时停止调度。 */
  advanceTurn() {
    if (this.game === null || this.output === null) {
      return;
    }
    try {
      this.game.advanceTurn();
      this.render();
      if (this.output.isGameOver || this.game.isReplayFinished) {
        this.stopTimer();
        this.pauseButton.disabled = true;
        this.pauseButton.textContent = this.isReplayMode ? REPLAY_BUTTON_TEXT.end : "游戏结束";
        this.speedSelect.disabled = true;
        this.onPlaybackEnd();
      }
      this.updateStatus();
    } catch (error) {
      this.stopTimer();
      this.pauseButton.disabled = true;
      this.speedSelect.disabled = true;
      this.status.textContent = `游戏发生错误：${error.message}`;
      console.error("Snake01 turn failed:", error);
    }
  }

  /** 更新占用变化的棋盘格及本回合统计。 */
  render() {
    if (this.output === null) {
      return;
    }

    const contents = new Map();
    const beanPositions = new Set();
    for (const bean of this.output.beans) {
      const key = bean.toKey();
      beanPositions.add(key);
      if (!this.beanImageByPosition.has(key)) {
        const imageNumber = BEAN_IMAGES[Math.floor(Math.random() * BEAN_IMAGES.length)];
        this.beanImageByPosition.set(key, imageNumber);
      }
      contents.set(key, {
        image: `bean${this.beanImageByPosition.get(key)}.png`,
        label: "豆子",
        className: "bean-sprite",
      });
    }
    for (const key of this.beanImageByPosition.keys()) {
      if (!beanPositions.has(key)) {
        this.beanImageByPosition.delete(key);
      }
    }

    for (const [playerIndex, player] of this.output.players.entries()) {
      if (!player.isAlive) {
        continue;
      }
      const imageNumber = PLAYER_IMAGES[playerIndex % PLAYER_IMAGES.length];
      const playerName = this.getPlayerDisplayName(player.playerId);
      for (const segment of player.segments) {
        const isHead = segment.equals(player.position);
        contents.set(segment.toKey(), {
          image: `snake_${isHead ? "head" : "body"}${imageNumber}.png`,
          label: `${playerName}${isHead ? "蛇头" : "蛇身"}`,
          className: isHead ? "snake-sprite snake-head" : "snake-sprite snake-body",
        });
      }
    }

    for (const key of new Set([...this.renderedItems.keys(), ...contents.keys()])) {
      const cell = this.cells.get(key);
      const item = contents.get(key);
      const previous = this.renderedItems.get(key);
      if (!item) {
        this.clearCell(key);
        continue;
      }
      if (item.image === previous?.image && item.label === previous.label) continue;
      const image = document.createElement("img");
      image.src = this.imageUrl(item.image);
      image.alt = item.label;
      image.className = item.className;
      image.draggable = false;
      cell.replaceChildren(image);
      cell.setAttribute("aria-label", item.label);
    }

    this.renderedItems = contents;
    this.turnCountElement.textContent = String(this.output.turnCount);
    this.beansEatenElement.textContent = String(this.output.beansEaten);
    this.updatePlayerStats();
  }

  /** 将引擎输出的统计映射到玩家卡片。 */
  updatePlayerStats() {
    if (this.output === null) {
      return;
    }
    for (const [index, player] of this.output.players.entries()) {
      const state = player.isWinner ? "胜利" : player.isAlive ? "存活" : "已淘汰";
      this.playerStatusElements[index].textContent = state;
      this.playerLengthElements[index].textContent = String(player.length);
      this.playerHealthElements[index].textContent = String(player.health);
      this.playerBeansElements[index].textContent = String(player.beansEaten);
      this.playerTurnsElements[index].textContent = String(player.survivalTurns);
      this.playerEliminationsElements[index].textContent = String(player.eliminatedPlayers);
    }
  }

  /**
   * 订阅对局中需要展示的重要事件。
   * @returns {void}
   */
  subscribeImportantEvents() {
    this.output.subscribe(SnakeReplayEventType.playerAteBean, (event) => {
      this.appendImportantEvent(
        `第 ${event.turnNumber} 回合：${this.getPlayerDisplayName(event.playerId)} `
          + `在 (${event.position.x}, ${event.position.y}) 吃到豆子，回复 `
          + `${event.healthRestored} 点生命值。`
      );
    });
    this.output.subscribe(SnakeReplayEventType.playerEliminated, (event) => {
      const reason = ELIMINATION_REASON_LABELS[event.eliminationReason]
        ?? ELIMINATION_REASON_LABELS[SnakeEliminationReason.unknown];
      const killers = event.killerPlayerIds.length > 0
        ? `（淘汰者：${event.killerPlayerIds
          .map((playerId) => this.getPlayerDisplayName(playerId))
          .join("、")}）`
        : "";
      this.appendImportantEvent(
        `第 ${event.turnNumber} 回合：${this.getPlayerDisplayName(event.playerId)} `
          + `因${reason}被淘汰${killers}。`
      );
    });
    this.output.subscribe(SnakeReplayEventType.gameEnded, (event) => {
      const winners = event.winnerPlayerIds.length > 0
        ? event.winnerPlayerIds
          .map((playerId) => this.getPlayerDisplayName(playerId))
          .join("、")
        : "无人获胜";
      this.appendImportantEvent(`第 ${event.turnNumber} 回合：游戏结束，最终胜者：${winners}。`);
    });
  }

  /**
   * 根据玩家标识返回对局页面使用的玩家名称。
   * @param {string} playerId 玩家标识。
   * @returns {string} 玩家显示名称。
   */
  getPlayerDisplayName(playerId) {
    if (this.playerDisplayNames.has(playerId)) return this.playerDisplayNames.get(playerId);
    const playerIndex = this.output.players.findIndex((player) => player.playerId === playerId);
    return playerIndex < 0 ? playerId : `玩家 ${playerIndex + 1}`;
  }

  /**
   * 清空重要事件记录并恢复空状态提示。
   * @returns {void}
   */
  resetImportantEventLog() {
    this.importantEventLog.replaceChildren();
    const emptyMessage = document.createElement("p");
    emptyMessage.className = "important-event-empty";
    emptyMessage.textContent = "暂无重要事件。";
    this.importantEventLog.append(emptyMessage);
  }

  /**
   * 将重要事件文本追加到滚动记录框底部。
   * @param {string} message 已格式化的事件文本。
   * @returns {void}
   */
  appendImportantEvent(message) {
    this.importantEventLog.querySelector(".important-event-empty")?.remove();
    const entry = document.createElement("p");
    entry.className = "important-event-entry";
    entry.textContent = message;
    this.importantEventLog.append(entry);
    this.importantEventLog.scrollTop = this.importantEventLog.scrollHeight;
  }

  /** 初始化或清空录像显示。 */
  resetReplay(width = 20, height = 20) {
    ++this.replayRevision;
    this.clearGame();
    this.createBoard(width, height);
    this.renderPlayerCards(0);
    this.pauseButton.disabled = true;
    this.pauseButton.textContent = REPLAY_BUTTON_TEXT.pause;
    this.speedSelect.disabled = false;
    this.updateStatus();
  }

  /** 清理计时器和上一局的输出订阅。 */
  clearGame() {
    this.stopTimer();
    if (this.game && this.output) this.game.unregisterOutput(this.output);
    this.game = null;
    this.output = null;
    this.hasStarted = false;
    this.isReplayMode = false;
    this.beanImageByPosition.clear();
    this.playerDisplayNames.clear();
    this.resetImportantEventLog();
  }

  /** 连接共有的输出视图并显示起始状态。 */
  attachGameOutput() {
    this.output = new SnakeGameOutput();
    this.game.registerOutput(this.output);
    this.output.subscribe(SnakeReplayEventType.gameEnded, () => this.updateStatus());
    this.subscribeImportantEvents();
    this.game.start();
    this.render();
  }

  /** 读取本地导入的文件。 */
  async loadReplayFile() {
    const file = this.replayFileInput.files?.[0];
    if (!file) return;
    this.replayFileInput.value = "";
    const revision = ++this.replayRevision;
    try {
      const json = await file.text();
      if (revision === this.replayRevision && this.canLoadReplay()) await this.loadReplay(json, revision);
    } catch (error) {
      if (revision === this.replayRevision) this.status.textContent = `回放载入失败：${error.message}`;
    }
  }

  /** 校验并播放本地或服务器返回的录像。 */
  async loadReplay(json, revision = ++this.replayRevision) {
    const dataset = SnakeReplayDataset.fromJson(json, new NativeJsonSerializer());
    if (!dataset.isGameStarted) throw new RangeError(REPLAY_NOT_STARTED);
    if (!Array.isArray(dataset.players) || dataset.players.length > MAX_REPLAY_PLAYERS) {
      throw new RangeError(`录像最多支持 ${MAX_REPLAY_PLAYERS} 名玩家。`);
    }
    const game = SnakeGame.createReplay(dataset);
    const usernames = [...new Set(dataset.players.map((player) => player.username).filter(Boolean))];
    const nicknames = await lookupReplayNicknames(usernames).catch(() => new Map());
    if (revision !== this.replayRevision || !this.canLoadReplay()) return;
    this.clearGame();
    this.game = game;
    this.isReplayMode = true;
    this.hasStarted = true;
    this.createBoard(game.width, game.height);
    this.applyReplayConfiguration(dataset);
    this.updatePlayerDisplayNames(dataset.players, nicknames);
    this.attachGameOutput();
    this.pauseButton.disabled = game.isReplayFinished;
    this.pauseButton.textContent = game.isReplayFinished ? REPLAY_BUTTON_TEXT.end : REPLAY_BUTTON_TEXT.pause;
    this.speedSelect.disabled = game.isReplayFinished;
    this.startTimer();
    this.updateStatus();
  }

  /** 比赛页允许直接更换当前载入的录像。 */
  canLoadReplay() { return true; }

  /** 创建与录像席位对应的状态卡片。 */
  applyReplayConfiguration(dataset) {
    this.renderPlayerCards(dataset.players.length);
  }

  /** 播放结束后供本机对局更新导出状态。 */
  onPlaybackEnd() {}

  /** 显示当前录像播放进度。 */
  updateStatus() {
    if (!this.output) {
      this.status.textContent = "载入录像即可播放对局。";
    } else if (this.output.isGameOver) {
      this.status.textContent = "对局回放已完成。";
    } else if (this.game.isReplayFinished) {
      this.status.textContent = `已播放全部 ${this.output.turnCount} 个录制回合，对局未结束。`;
    } else {
      const state = this.isRunning ? "回放中" : "回放已暂停";
      this.status.textContent = `${state} · 第 ${this.output.turnCount} 回合`;
    }
  }
}

