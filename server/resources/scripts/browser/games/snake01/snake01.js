import { playerAvatar } from '../../shared/player_card.js';
import { NativeJsonSerializer, RandomBeanGenerator, SnakeDirection, SnakeGame, SnakeGameBotContainer, SnakeGameBotExample, SnakeGameConfiguration, SnakeGameInput, SnakePlayerDefinition } from "../../../common/games/snake01/index.js";
import { createSnakeSeats, findSnakeRuleError, SNAKE_RULE_FIELDS } from "../../../common/games/snake01/snake_rules.js";
import { MAX_REPLAY_PLAYERS } from "../../../common/match_protocol.js";
import { SNAKE01_MATCH } from "../../../common/games/snake01/snake_match_protocol.js";
import { SnakeReplayPage } from "./snake_replay.js";
import { ArenaChallenge } from "../../arena/challenge.js";

const MIN_PLAYER_COUNT = 1;
const MAX_PLAYER_COUNT = MAX_REPLAY_PLAYERS;
const DEFAULT_BOARD_DIMENSION = 9;
const PLAYER_TYPE_BOT = "bot";
const PLAYER_TYPE_LOCAL_ONE = "local-player-1";
const PLAYER_TYPE_LOCAL_TWO = "local-player-2";
const PLAYER_ID_PREFIX = "player-";
const INITIAL_PLAYER_ONE_DIRECTION = SnakeDirection.right;
const INITIAL_PLAYER_TWO_DIRECTION = SnakeDirection.left;
const PLAYER_TYPE_OPTIONS = [
  [PLAYER_TYPE_BOT, "机器人"],
  [PLAYER_TYPE_LOCAL_ONE, "本机玩家 1"],
  [PLAYER_TYPE_LOCAL_TWO, "本机玩家 2"],
];

const WASD_KEY_MAP = Object.freeze({
  w: SnakeDirection.up,
  d: SnakeDirection.right,
  s: SnakeDirection.down,
  a: SnakeDirection.left,
});

const ARROW_KEY_MAP = Object.freeze({
  ArrowUp: SnakeDirection.up,
  ArrowRight: SnakeDirection.right,
  ArrowDown: SnakeDirection.down,
  ArrowLeft: SnakeDirection.left,
});

/**
 * 键盘输入控制器基类，负责维护单个玩家的当前方向并响应绑定按键。
 */
class KeyboardSnakeGameInput extends SnakeGameInput {
  keyDirections;
  direction;

  constructor(keyDirections, initialDirection) {
    super();
    this.keyDirections = keyDirections;
    this.direction = initialDirection;
  }

  /**
   * 重置控制器保存的当前方向。
   * @param {number} direction 目标移动方向。
   * @returns {void}
   */
  setDirection(direction) {
    this.direction = direction;
  }

  /**
   * 处理键盘按键事件，若命中本控制器映射则更新方向并返回 true。
   * @param {string} key 按键名称。
   * @returns {boolean} 是否命中并处理了该按键。
   */
  handleKey(key) {
    const nextDirection = this.keyDirections[key];
    if (nextDirection === undefined) {
      return false;
    }
    this.direction = nextDirection;
    return true;
  }

  /**
   * 返回当前回合为所属玩家选择的移动方向。
   * @param {string} _playerId 玩家标识。
   * @param {number} currentDirection 玩家当前移动方向。
   * @returns {number} 移动方向。
   */
  getDirection(_playerId, currentDirection) {
    return this.direction ?? currentDirection;
  }
}

/**
 * 使用 WASD 按键操控的玩家输入控制器。
 */
class WasdSnakeGameInput extends KeyboardSnakeGameInput {
  constructor(initialDirection) {
    super(WASD_KEY_MAP, initialDirection);
  }

  handleKey(key) {
    const normalizedKey = key.length === 1 ? key.toLowerCase() : key;
    return super.handleKey(normalizedKey);
  }
}

/**
 * 使用方向键操控的玩家输入控制器。
 */
class ArrowKeySnakeGameInput extends KeyboardSnakeGameInput {
  constructor(initialDirection) {
    super(ARROW_KEY_MAP, initialDirection);
  }
}


/** 对局设置、本机键盘控制和直播模式。 */
class Snake01Page extends SnakeReplayPage {
  parseIntegerInput(inputElement) {
    const rawValue = inputElement.value.trim();
    if (!/^-?\d+$/.test(rawValue)) {
      return null;
    }
    const parsed = Number.parseInt(rawValue, 10);
    return Number.isSafeInteger(parsed) ? parsed : null;
  }

  /**
   * 根据人数选择更新玩家类型选项与玩家信息卡片。
   * @returns {void}
   */
  updatePlayerSetup() {
    const previousTypes = this.playerTypeSelects.map((select) => select.value);
    const playerCount = this.parseIntegerInput(this.playerCountSelect);
    if (playerCount === null
      || playerCount < MIN_PLAYER_COUNT
      || playerCount > MAX_PLAYER_COUNT) {
      throw new RangeError(`玩家人数必须是 ${MIN_PLAYER_COUNT} 到 ${MAX_PLAYER_COUNT} 之间的整数。`);
    }

    this.playerTypeFields.replaceChildren();
    this.playerTypeSelects = [];
    for (let index = 0; index < playerCount; index += 1) {
      const playerNumber = index + 1;
      const field = document.createElement("div");
      field.className = "player-type-field";
      const label = document.createElement("label");
      label.htmlFor = `player-${playerNumber}-type`;
      label.textContent = `玩家 ${playerNumber} 类型`;
      const select = document.createElement("select");
      select.id = label.htmlFor;
      select.setAttribute("aria-label", label.textContent);
      for (const [value, text] of PLAYER_TYPE_OPTIONS) {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = text;
        select.append(option);
      }
      select.value = previousTypes[index] ?? PLAYER_TYPE_BOT;
      select.addEventListener("change", () => this.handlePlayerTypeChange(select));
      field.append(label, select);
      this.playerTypeFields.append(field);
      this.playerTypeSelects.push(select);
    }
    this.renderPlayerCards(playerCount);
    this.updatePlayerControlLabels();
    this.resetStatsDisplay(this.maximumHealthInput.value);
  }

  /**
   * 验证本机玩家类型唯一，并同步更新玩家控制方式标签。
   * @param {HTMLSelectElement} select 刚刚更改的玩家类型选择框。
   * @returns {void}
   */
  handlePlayerTypeChange(select) {
    if (select.value !== PLAYER_TYPE_BOT
      && this.playerTypeSelects.some(
        (otherSelect) => otherSelect !== select && otherSelect.value === select.value
      )) {
      const selectedType = PLAYER_TYPE_OPTIONS.find(([value]) => value === select.value);
      window.alert(`${selectedType[1]}已分配给其他玩家。`);
      select.value = PLAYER_TYPE_BOT;
    }
    this.updatePlayerControlLabels();
  }

  /**
   * 将每个玩家选中的控制类型显示在状态卡片上。
   * @returns {void}
   */
  updatePlayerControlLabels() {
    const cards = this.playerCardList.querySelectorAll(".player-card");
    const localSeat = this.playerTypeSelects.findIndex(select => select.value !== PLAYER_TYPE_BOT);
    for (let index = 0; index < cards.length; index += 1) {
      const type = this.playerTypeSelects[index]?.value ?? PLAYER_TYPE_BOT;
      const controlText = this.isReplayMode
        ? "录像"
        : type === PLAYER_TYPE_LOCAL_ONE
          ? "W A S D"
          : type === PLAYER_TYPE_LOCAL_TWO
            ? "方向键"
            : index === this.challengerSeat ? this.challenge.selected.nickname : "机器人";
      cards[index].querySelector(".player-controls").textContent = controlText;
      const name = cards[index].querySelector(".player-name");
      name.querySelector(".pc-trigger")?.remove();
      if (this.isReplayMode) continue;
      if (index === localSeat && this.localUser) name.prepend(playerAvatar(this.localUser));
      else if (index === this.challengerSeat && this.challenge.selected) name.prepend(playerAvatar(this.challenge.selected, "snake01"));
    }
  }

  setSettingsDisabled(disabled) {
    this.challenge.lock(disabled);
    for (const input of this.settingsInputs) {
      input.disabled = disabled;
    }
    for (const select of this.playerTypeSelects) {
      select.disabled = disabled;
    }
  }

  /**
   * 将录像内的游戏配置反映到设置面板和玩家卡片上。
   * @param {SnakeReplayDataset} dataset 已通过验证的录像数据集。
   * @returns {void}
   */
  applyReplayConfiguration(dataset) {
    for (const { key } of SNAKE_RULE_FIELDS) this.ruleInputs[key].value = String(dataset[key]);
    this.playerCountSelect.value = String(dataset.players.length);
    this.updatePlayerSetup();
    this.setSettingsDisabled(true);
    this.settingsError.textContent = "";
    this.startButton.hidden = true;
    this.exportButton.disabled = true;
    this.replayButton.disabled = true;
    this.replayFileInput.disabled = true;
  }

  get challengerSeat() {
    return this.challenge?.selected ? this.playerTypeSelects.findIndex(select => select.value === PLAYER_TYPE_BOT) : -1;
  }

  async startGame() {
    if (this.hasStarted || this.startButton.disabled) {
      return;
    }

    const revision = ++this.replayRevision;
    let configuration;
    try {
      this.challenge.validate();
      configuration = this.buildConfigurationFromSettings();
      if (this.challenge.selected) {
        this.startButton.disabled = this.replayButton.disabled = this.replayFileInput.disabled = true;
        this.setSettingsDisabled(true);
        await this.challenge.open(this.challengerSeat, crypto.getRandomValues(new Uint32Array(1))[0]);
        if (revision !== this.replayRevision) return;
      }
      this.createGame(configuration);
    } catch (error) {
      if (revision !== this.replayRevision) return;
      this.challenge.close();
      this.startButton.disabled = this.replayButton.disabled = this.replayFileInput.disabled = false;
      this.setSettingsDisabled(false);
      this.settingsError.textContent = error.message;
      return;
    }

    this.hasStarted = true;
    this.isReplayMode = false;
    this.setSettingsDisabled(true);
    this.startButton.hidden = true;
    this.pauseButton.disabled = false;
    this.pauseButton.textContent = "暂停游戏";
    this.exportButton.disabled = true;
    this.replayButton.disabled = true;
    this.replayFileInput.disabled = true;
    this.speedSelect.disabled = false;
    this.startTimer();
    this.updateStatus();
  }

  /** 同步结算前取得参赛 Bot 的方向。暂停期间保留已算好的这一步，不重复决策。 */
  async advanceTurn() {
    const output = this.output;
    const seat = this.challengerSeat;
    if (this.isReplayMode || seat < 0 || !output?.players[seat]?.isAlive) return super.advanceTurn();
    if (this.deciding) return;
    this.deciding = true;
    try {
      if (this.readyTurn !== output.turnCount) {
        const { players, beans, width, height, turnCount, beansGenerated, beansEaten } = output;
        const direction = await this.challenge.decide({ players, beans, width, height, turnCount, beansGenerated, beansEaten });
        if (this.output !== output) return;
        this.challengeInput.setDirection(direction);
        this.readyTurn = turnCount;
      }
      if (this.isRunning) super.advanceTurn();
      if (!output.players[seat].isAlive) this.challenge.close();
    } catch (error) {
      if (this.output !== output) return;
      this.stopTimer();
      this.challenge.close();
      this.pauseButton.disabled = true;
      this.status.textContent = error.message;
    } finally {
      if (this.output === output) this.deciding = false;
    }
  }

  handleKeyDown(event) {
    if (this.isReplayMode) {
      return;
    }
    if (event.target instanceof HTMLElement
      && event.target.closest("select, input, textarea, [contenteditable='true']")) {
      return;
    }

    for (const controller of this.inputControllers) {
      if (controller.handleKey(event.key)) {
        event.preventDefault();
        break;
      }
    }
  }

  /**
   * 将已结束对局的完整录像数据显示在可复制的文本面板中。
   * @returns {void}
   */
  showReplayExport() {
    if (this.game === null || this.output === null || !this.output.isGameOver) {
      return;
    }
    const dataset = this.game.exportReplayDataset();
    this.exportTextArea.value = dataset.toJson(new NativeJsonSerializer());
    this.exportDialog.showModal();
    this.exportTextArea.focus();
    this.exportTextArea.select();
  }

  createGame(configuration) {
    this.clearGame();
    this.createBoard(configuration.width, configuration.height);
    this.game = new SnakeGame(configuration, null, new RandomBeanGenerator());
    this.updatePlayerDisplayNames(configuration.players);
    for (let index = 0; index < configuration.players.length; index += 1) {
      const playerDefinition = configuration.players[index];
      const selectedType = this.playerTypeSelects[index].value;
      if (selectedType === PLAYER_TYPE_LOCAL_ONE) {
        this.player1Input.setDirection(playerDefinition.initialDirection);
        this.game.registerInput(playerDefinition.playerId, this.player1Input);
      } else if (selectedType === PLAYER_TYPE_LOCAL_TWO) {
        this.player2Input.setDirection(playerDefinition.initialDirection);
        this.game.registerInput(playerDefinition.playerId, this.player2Input);
      } else if (index === this.challengerSeat) {
        this.challengeInput = new KeyboardSnakeGameInput({}, playerDefinition.initialDirection);
        this.game.registerInput(playerDefinition.playerId, this.challengeInput);
        this.readyTurn = -1;
        this.deciding = false;
      } else {
        const bot = new SnakeGameBotContainer(new SnakeGameBotExample());
        this.botRegistrations.push(bot.registerToGame(this.game, playerDefinition.playerId));
      }
    }

    this.attachGameOutput();
  }

  updateStatus() {
    if (this.isReplayMode) {
      super.updateStatus();
      return;
    }
    if (this.output !== null && this.output.isGameOver) {
      const winner = this.output.players.find((player) => player.isWinner);
      this.status.textContent = winner
        ? `${this.getPlayerDisplayName(winner.playerId)} 获胜！点击“重新开始”调整设置或再来一局。`
        : "本局平局：所有玩家均已淘汰。点击“重新开始”调整设置或再来一局。";
    } else if (this.isRunning) {
      const localControls = this.playerTypeSelects
        .map((select, index) => {
          if (select.value === PLAYER_TYPE_LOCAL_ONE) {
            return `玩家 ${index + 1} 使用 WASD`;
          }
          if (select.value === PLAYER_TYPE_LOCAL_TWO) {
            return `玩家 ${index + 1} 使用方向键`;
          }
          return null;
        })
        .filter((description) => description !== null);
      this.status.textContent = localControls.length === 0
        ? "游戏进行中：所有玩家均由机器人控制。"
        : `游戏进行中：${localControls.join("，")}。`;
    } else if (!this.hasStarted) {
      this.status.textContent = "准备就绪：可在左侧设置地图与豆子参数，点击“开始游戏”创建对局。";
    } else {
      this.status.textContent = "游戏已暂停：点击“继续游戏”恢复。";
    }
  }

  /** 初始化本机游戏设置及控制器。 */
  constructor(localUser) {
    super();
    this.localUser = localUser;
    this.startButton = document.querySelector("#start-game");
    this.exportButton = document.querySelector("#export-game");
    this.exportDialog = document.querySelector("#replay-export-dialog");
    this.exportTextArea = document.querySelector("#replay-export-json");
    this.settingsError = document.querySelector("#settings-error");
    this.playerCountSelect = document.querySelector("#config-player-count");
    this.playerTypeFields = document.querySelector("#player-type-fields");
    this.ruleInputs = Object.fromEntries(SNAKE_RULE_FIELDS.map(({ key, id }) => [key, document.getElementById(id)]));
    this.maximumHealthInput = this.ruleInputs.maximumHealth;
    this.settingsInputs = [...Object.values(this.ruleInputs), this.playerCountSelect];
    this.playerTypeSelects = [];
    this.botRegistrations = [];
    this.player1Input = new WasdSnakeGameInput(INITIAL_PLAYER_ONE_DIRECTION);
    this.player2Input = new ArrowKeySnakeGameInput(INITIAL_PLAYER_TWO_DIRECTION);
    this.inputControllers = [this.player1Input, this.player2Input];
    this.challenge = new ArenaChallenge("snake01", () => {
      if (this.challenge.selected && this.playerTypeSelects.length === 1) {
        this.playerCountSelect.value = "2";
        this.updatePlayerSetup();
        this.playerTypeSelects[0].value = PLAYER_TYPE_LOCAL_ONE;
      }
      if (this.challenge.direct && this.challenge.selected) {
        this.challenge.direct = false;
        for (const [key, value] of Object.entries(this.challenge.selected.rules)) this.ruleInputs[key].value = String(value);
        this.previewBoardDimensions(this.readRules());
      }
      this.updatePlayerControlLabels();
    });

    this.startButton.addEventListener("click", () => this.startGame());
    this.exportButton.addEventListener("click", () => this.showReplayExport());
    document.querySelector("#restart-game").addEventListener("click", () => this.resetToSetup());
    document.querySelector("#game-settings-form").addEventListener("submit", (event) => {
      event.preventDefault();
      this.startGame();
    });
    for (const [key, input] of Object.entries(this.ruleInputs)) {
      input.addEventListener("input", () => {
        const rules = this.readRules();
        this.showRuleError(rules);
        if (key === "width" || key === "height") this.previewBoardDimensions(rules);
      });
    }
    this.playerCountSelect.addEventListener("change", () => {
      this.updatePlayerSetup();
      this.showRuleError(this.readRules());
    });
    document.addEventListener("keydown", (event) => this.handleKeyDown(event));

    this.updatePlayerSetup();
    this.resetToSetup();
  }

  /** 按当前表单生成规则对象。 */
  readRules() {
    return Object.fromEntries(Object.entries(this.ruleInputs).map(([key, input]) => [key, this.parseIntegerInput(input)]));
  }

  /** 就地显示规则错误，并标识对应的输入框。 */
  showRuleError(rules) {
    const issue = findSnakeRuleError(rules, Number(this.playerCountSelect.value));
    this.settingsError.textContent = issue?.message ?? "";
    for (const [key, input] of Object.entries(this.ruleInputs)) {
      input.setAttribute("aria-invalid", String(issue?.key === key));
    }
    return issue;
  }

  /** 输入有效的宽高后预览棋盘。 */
  previewBoardDimensions({ width, height }) {
    if (!this.hasStarted && SNAKE_RULE_FIELDS.slice(0, 2).every(({ key, min, max }) => {
      const value = key === "width" ? width : height;
      return Number.isInteger(value) && value >= min && value <= max;
    })
      && (width !== this.boardWidth || height !== this.boardHeight)) {
      this.createBoard(width, height);
    }
  }

  /** 生成引擎配置并关联本机用户与 Bot 席位。 */
  buildConfigurationFromSettings() {
    const rules = this.readRules();
    const issue = this.showRuleError(rules);
    if (issue) {
      this.ruleInputs[issue.key].focus();
      throw new RangeError(issue.message);
    }
    const count = this.parseIntegerInput(this.playerCountSelect);
    if (count === null || count < MIN_PLAYER_COUNT || count > MAX_PLAYER_COUNT) {
      throw new RangeError(`玩家人数必须是 ${MIN_PLAYER_COUNT} 到 ${MAX_PLAYER_COUNT} 之间的整数。`);
    }
    const localSeat = this.playerTypeSelects.findIndex((select) => select.value !== PLAYER_TYPE_BOT);
    const configuration = Object.assign(new SnakeGameConfiguration(), rules);
    configuration.players = createSnakeSeats(rules.width, rules.height, count).map(({ position, direction }, index) => {
      if (index === this.challengerSeat) {
        return new SnakePlayerDefinition(PLAYER_ID_PREFIX + (index + 1), position, direction, undefined, this.challenge.selected.nickname);
      }
      const isBot = this.playerTypeSelects[index].value === PLAYER_TYPE_BOT;
      return new SnakePlayerDefinition(`${PLAYER_ID_PREFIX}${index + 1}`, position, direction,
        isBot ? SNAKE01_MATCH.systemBotUsername : index === localSeat ? this.localUser.username : undefined,
        index === localSeat ? this.localUser.nickname : undefined);
    });
    return configuration;
  }

  /** 结束当前本机局或回放，恢复配置面板。 */
  resetToSetup() {
    ++this.replayRevision;
    this.challenge.close();
    for (const registration of this.botRegistrations) registration.cancel();
    this.botRegistrations = [];
    this.clearGame();
    const rules = this.readRules();
    const [width, height] = SNAKE_RULE_FIELDS.slice(0, 2).map(({ key, min, max }) =>
      rules[key] !== null && rules[key] >= min && rules[key] <= max ? rules[key] : DEFAULT_BOARD_DIMENSION);
    this.createBoard(width, height);
    this.setSettingsDisabled(false);
    this.updatePlayerDisplayNames();
    this.updatePlayerControlLabels();
    this.startButton.hidden = false;
    this.startButton.disabled = false;
    this.pauseButton.disabled = true;
    this.pauseButton.textContent = "暂停游戏";
    this.exportButton.disabled = true;
    this.replayButton.disabled = false;
    this.replayFileInput.disabled = false;
    this.speedSelect.disabled = false;
    this.resetStatsDisplay(this.maximumHealthInput.value);
    this.showRuleError(rules);
    this.updateStatus();
  }

  /** 本机页面仅从准备状态载入录像。 */
  canLoadReplay() { return !this.hasStarted; }

  /** 已结束的本机游戏开放录像导出，并提示胜负。 */
  onPlaybackEnd() {
    this.challenge.close();
    this.exportButton.disabled = !this.output.isGameOver;
    if (!this.isReplayMode) {
      const winner = this.output.players.find((player) => player.isWinner);
      window.alert(winner ? `${this.getPlayerDisplayName(winner.playerId)} 获胜！` : "本局平局：所有玩家均已淘汰。");
    }
  }
}

/** 使用当前登录账号初始化本机对局及回放页面。 */
export function initializeSnake01Page(localUser) {
  new Snake01Page(localUser);
}
