import assert from "node:assert/strict";
import test from "node:test";
import { MATCH_MODE } from "../../resources/scripts/common/match_protocol.js";
import { SNAKE01_MATCH } from "../../resources/scripts/common/games/snake01/snake_match_protocol.js";
import {
  BeanGenerator,
  GridPosition,
  ISnakeGameBot,
  NativeJsonSerializer,
  RandomBeanGenerator,
  SnakeDirection,
  SnakeGame,
  SnakeGameBotContainer,
  SnakeGameBotExample,
  SnakeGameConfiguration,
  SnakeGameInput,
  SnakeGameOutput,
  SnakeEliminationReason,
  SnakePlayerDefinition,
  SnakeReplayDataset,
  SnakeReplayEventType,
} from "../../resources/scripts/common/games/snake01/index.js";

class PlannedBeanGenerator extends BeanGenerator {
  constructor(waves = []) {
    super();
    this.waves = [...waves];
  }

  generateBeans() {
    return this.waves.shift() ?? [];
  }
}

class RecordingBeanGenerator extends BeanGenerator {
  constructor(waves = []) {
    super();
    this.waves = [...waves];
    this.calls = [];
  }

  generateBeans(context) {
    this.calls.push({
      turnNumber: context.turnNumber,
      maximumCount: context.maximumCount,
      emptyCellKeys: new Set(context.emptyCells.map((position) => position.toKey())),
    });
    return (this.waves.shift() ?? []).slice(0, context.maximumCount);
  }
}

class PlayerDirectionInput extends SnakeGameInput {
  constructor(directions = []) {
    super();
    this.directions = Array.isArray(directions) ? [...directions] : [directions];
  }

  getDirection(_playerId, currentDirection) {
    return this.directions.length > 0 ? this.directions.shift() : currentDirection;
  }
}

function registerPlayerDirections(game, directionsByPlayer) {
  for (const [playerId, directions] of Object.entries(directionsByPlayer)) {
    game.registerInput(playerId, new PlayerDirectionInput(directions));
  }
}

function createGame(players, beanWaves = [[]]) {
  const configuration = new SnakeGameConfiguration();
  configuration.width = 9;
  configuration.height = 9;
  configuration.minimumBeansPerGeneration = 0;
  configuration.maximumBeansPerGeneration = 2;
  configuration.beanGenerationIntervalTurns = 0;
  configuration.beanGenerationMaxLimit = 10;
  configuration.players = players;
  return new SnakeGame(
    configuration,
    null,
    new PlannedBeanGenerator(beanWaves),
  );
}

function player(playerId, x, y, direction) {
  return new SnakePlayerDefinition(
    playerId,
    new GridPosition(x, y),
    direction,
  );
}

test("starts with beans and grows a player when it eats one", () => {
  const game = createGame(
    [
      player("player-1", 1, 1, SnakeDirection.right),
      player("player-2", 7, 7, SnakeDirection.left),
    ],
    [[new GridPosition(3, 1)], []],
  );
  registerPlayerDirections(game, {
    "player-1": [SnakeDirection.right, SnakeDirection.right],
    "player-2": [SnakeDirection.left, SnakeDirection.left],
  });

  game.start();
  assert.equal(game.beans.length, 1);
  assert.equal(game.players[0].length, 1);

  game.advanceTurn();
  assert.equal(game.players[0].length, 1);
  game.advanceTurn();

  assert.equal(game.turnCount, 2);
  assert.equal(game.beansEaten, 1);
  assert.equal(game.beansGenerated, 1);
  assert.equal(game.players[0].length, 2);
  assert.equal(game.players[0].beansEaten, 1);
  assert.equal(game.players[0].health, 100);
  assert.deepEqual(game.players[0].position, new GridPosition(3, 1));
  assert.equal(game.beans.length, 0);
});

test("health decreases each turn and bean healing is capped at maximum health", () => {
  const configuration = new SnakeGameConfiguration();
  configuration.width = 9;
  configuration.height = 9;
  configuration.minimumBeansPerGeneration = 0;
  configuration.maximumBeansPerGeneration = 1;
  configuration.beanGenerationIntervalTurns = 0;
  configuration.beanGenerationMaxLimit = 10;
  configuration.maximumHealth = 5;
  configuration.beanHealthRestore = 3;
  configuration.healthCostPerTurn = 1;
  configuration.players = [player("player-1", 2, 2, SnakeDirection.right)];
  const game = new SnakeGame(
    configuration,
    null,
    new PlannedBeanGenerator([[new GridPosition(4, 2)], []])
  );
  registerPlayerDirections(game, {
    "player-1": [
      SnakeDirection.right,
      SnakeDirection.right,
      SnakeDirection.right,
    ],
  });

  game.start();
  assert.equal(game.players[0].health, 5);
  game.advanceTurn();
  assert.equal(game.players[0].health, 4);
  game.advanceTurn();
  assert.equal(game.players[0].health, 5);
  game.advanceTurn();
  assert.equal(game.players[0].health, 4);
});

test("a player is eliminated when turn health cost reduces health to zero", () => {
  const configuration = new SnakeGameConfiguration();
  configuration.width = 9;
  configuration.height = 9;
  configuration.minimumBeansPerGeneration = 0;
  configuration.maximumBeansPerGeneration = 0;
  configuration.beanGenerationIntervalTurns = 0;
  configuration.beanGenerationMaxLimit = 10;
  configuration.maximumHealth = 2;
  configuration.beanHealthRestore = 0;
  configuration.healthCostPerTurn = 1;
  configuration.players = [player("player-1", 2, 2, SnakeDirection.right)];
  const game = new SnakeGame(configuration, null, new PlannedBeanGenerator([[]]));
  const output = new SnakeGameOutput();
  game.registerOutput(output);
  const eliminatedEvents = [];
  output.subscribe(SnakeReplayEventType.playerEliminated, (event) => {
    eliminatedEvents.push(event);
  });
  registerPlayerDirections(game, {
    "player-1": [SnakeDirection.right, SnakeDirection.right],
  });
  game.start();

  game.advanceTurn();
  assert.equal(game.players[0].health, 1);
  assert.equal(game.players[0].isAlive, true);

  game.advanceTurn();
  assert.equal(game.players[0].health, 0);
  assert.equal(game.players[0].isAlive, false);
  assert.equal(game.isGameOver, true);
  assert.equal(eliminatedEvents[0].turnNumber, 2);
  assert.equal(eliminatedEvents[0].eliminationReason, SnakeEliminationReason.healthDepleted);

  const serializer = new NativeJsonSerializer();
  const dataset = SnakeReplayDataset.fromJson(
    game.exportReplayDataset().toJson(serializer),
    serializer,
  );
  const replay = SnakeGame.createReplay(dataset);
  assert.equal(replay.isReplayFinished, false);
  replay.start();
  replay.advanceTurn();
  assert.equal(replay.isReplayFinished, false);
  replay.advanceTurn();
  assert.equal(replay.isReplayFinished, true);
  assert.equal(replay.isGameOver, true);
  assert.equal(replay.players[0].health, 0);
});

test("plays native and legacy Agent Lab recordings through the last recorded turn", () => {
  const candidate = SNAKE01_MATCH.candidatePlayerId;
  const game = createGame([player(candidate, 2, 2, SnakeDirection.right)]);
  registerPlayerDirections(game, { [candidate]: [SnakeDirection.right] });
  game.start();
  game.advanceTurn();
  assert.equal(game.isReplayFinished, false);
  const serializer = new NativeJsonSerializer();
  const dataset = game.exportReplayDataset();

  for (const json of [dataset.toJson(serializer), JSON.stringify({ mode: MATCH_MODE.solo, replay: dataset })]) {
    const replay = SnakeGame.createReplay(SnakeReplayDataset.fromJson(json, serializer));
    replay.start();
    assert.equal(replay.isReplayFinished, false);
    replay.advanceTurn();
    assert.equal(replay.isReplayFinished, true);
    assert.equal(replay.isGameOver, false);
    assert.deepEqual(replay.players, game.players);
  }
});

test("preserves account identities at the start of a replay without changing turn player IDs", () => {
  const { candidatePlayerId, baselinePlayerId, systemBotUsername } = SNAKE01_MATCH;
  const identity = { username: "ai-account", nickname: "测试机器人" };
  const game = createGame([
    new SnakePlayerDefinition(candidatePlayerId, new GridPosition(2, 2), SnakeDirection.right, identity.username, identity.nickname),
    new SnakePlayerDefinition(baselinePlayerId, new GridPosition(7, 7), SnakeDirection.left, systemBotUsername),
  ]);
  registerPlayerDirections(game, { [candidatePlayerId]: [SnakeDirection.right], [baselinePlayerId]: [SnakeDirection.left] });
  game.start();
  game.advanceTurn();

  const serializer = new NativeJsonSerializer();
  const json = game.exportReplayDataset().toJson(serializer);
  const data = JSON.parse(json);
  const identities = data.players.map(({ playerId, username, nickname }) => ({ playerId, username, nickname }));
  assert.deepEqual(identities, [
    { playerId: candidatePlayerId, ...identity },
    { playerId: baselinePlayerId, username: systemBotUsername, nickname: undefined },
  ]);
  assert.deepEqual(data.turns[0].players.map(({ playerId, username }) => ({ playerId, username })), [
    { playerId: candidatePlayerId, username: undefined },
    { playerId: baselinePlayerId, username: undefined },
  ]);
  const replay = SnakeGame.createReplay(SnakeReplayDataset.fromJson(json, serializer));
  replay.start();
  replay.advanceTurn();
  assert.deepEqual(replay.exportReplayDataset().players, game.exportReplayDataset().players);
});

test("supports games with any player count from one through twelve", () => {
  for (let playerCount = 1; playerCount <= 12; playerCount += 1) {
    const configuration = new SnakeGameConfiguration();
    configuration.width = 9;
    configuration.height = 9;
    configuration.minimumBeansPerGeneration = 0;
    configuration.maximumBeansPerGeneration = 0;
    configuration.beanGenerationIntervalTurns = 0;
    configuration.beanGenerationMaxLimit = 10;
    configuration.players = Array.from({ length: playerCount }, (_, index) => {
      const column = index % 4;
      const row = Math.floor(index / 4);
      return player(
        `player-${index + 1}`,
        1 + column * 2,
        1 + row * 2,
        SnakeDirection.up
      );
    });

    const game = new SnakeGame(configuration, null, new PlannedBeanGenerator([[]]));
    registerPlayerDirections(game, Object.fromEntries(
      configuration.players.map((definition) => [
        definition.playerId,
        [SnakeDirection.up],
      ])
    ));
    game.start();
    game.advanceTurn();

    assert.equal(game.players.length, playerCount);
    assert.equal(game.players.filter((snapshot) => snapshot.isAlive).length, playerCount);
    assert.equal(game.isGameOver, false);
  }
});

test("a single-player game ends only when its player is eliminated", () => {
  const game = createGame([
    player("player-1", 2, 2, SnakeDirection.left),
  ]);
  registerPlayerDirections(game, {
    "player-1": [SnakeDirection.left, SnakeDirection.left],
  });
  game.start();

  assert.equal(game.isGameOver, false);
  game.advanceTurn();
  assert.equal(game.players[0].isAlive, true);
  assert.equal(game.isGameOver, false);

  game.advanceTurn();
  assert.equal(game.players[0].isAlive, false);
  assert.equal(game.isGameOver, true);
});

test("random bean generation uses distinct open cells inside the walls", () => {
  const configuration = new SnakeGameConfiguration();
  configuration.width = 9;
  configuration.height = 9;
  configuration.minimumBeansPerGeneration = 2;
  configuration.maximumBeansPerGeneration = 2;
  configuration.beanGenerationIntervalTurns = 0;
  configuration.beanGenerationMaxLimit = 10;
  configuration.players = [
    player("player-1", 1, 1, SnakeDirection.right),
    player("player-2", 7, 7, SnakeDirection.left),
  ];
  const game = new SnakeGame(configuration, null, new RandomBeanGenerator(42));
  game.start();

  const beanKeys = game.beans.map((bean) => bean.toKey());
  assert.equal(beanKeys.length, 2);
  assert.equal(new Set(beanKeys).size, 2);
  for (const bean of game.beans) {
    assert.ok(bean.x > 0 && bean.x < 8);
    assert.ok(bean.y > 0 && bean.y < 8);
    assert.equal(bean.equals(new GridPosition(1, 1)), false);
    assert.equal(bean.equals(new GridPosition(7, 7)), false);
  }
});

test("a length-one player can turn around without hitting its previous head cell", () => {
  const game = createGame([
    player("player-1", 2, 2, SnakeDirection.right),
  ]);
  registerPlayerDirections(game, {
    "player-1": [SnakeDirection.right, SnakeDirection.left],
  });
  game.start();

  game.advanceTurn();
  game.advanceTurn();

  assert.equal(game.players[0].isAlive, true);
  assert.equal(game.players[0].length, 1);
  assert.deepEqual(game.players[0].position, new GridPosition(2, 2));
});

test("eliminates a player that reaches the wall and declares the survivor winner", () => {
  const game = createGame([
    player("player-1", 1, 1, SnakeDirection.left),
    player("player-2", 7, 7, SnakeDirection.left),
  ]);
  registerPlayerDirections(game, {
    "player-1": [SnakeDirection.left],
    "player-2": [SnakeDirection.left],
  });
  game.start();

  game.advanceTurn();

  assert.equal(game.players[0].isAlive, false);
  assert.deepEqual(game.players[0].segments, []);
  assert.equal(game.players[1].isAlive, true);
  assert.equal(game.players[1].isWinner, true);
  assert.equal(game.isGameOver, true);
});

test("eliminates a player that moves into a body segment other than its vacating tail", () => {
  const game = createGame(
    [
      player("player-1", 1, 1, SnakeDirection.right),
      player("player-2", 7, 7, SnakeDirection.left),
    ],
    [[new GridPosition(3, 1), new GridPosition(4, 1)], [], []],
  );
  const output = new SnakeGameOutput();
  game.registerOutput(output);
  const eliminatedEvents = [];
  output.subscribe(SnakeReplayEventType.playerEliminated, (event) => {
    eliminatedEvents.push(event);
  });
  registerPlayerDirections(game, {
    "player-1": [
      SnakeDirection.right,
      SnakeDirection.right,
      SnakeDirection.right,
      SnakeDirection.left,
    ],
    "player-2": [
      SnakeDirection.left,
      SnakeDirection.left,
      SnakeDirection.left,
      SnakeDirection.left,
    ],
  });
  game.start();

  game.advanceTurn();
  game.advanceTurn();
  game.advanceTurn();
  game.advanceTurn();

  assert.equal(game.players[0].isAlive, false);
  assert.equal(game.players[0].length, 3);
  assert.equal(game.players[0].eliminatedPlayers, 0);
  assert.equal(game.players[1].isWinner, true);
  assert.equal(eliminatedEvents[0].eliminationReason, SnakeEliminationReason.bodyCollision);
});

test("a player can enter an opponent's tail cell when that tail moves away", () => {
  const game = createGame(
    [
      player("player-1", 2, 3, SnakeDirection.right),
      player("player-2", 2, 1, SnakeDirection.up),
    ],
    [[new GridPosition(4, 3)], []],
  );
  registerPlayerDirections(game, {
    "player-1": [SnakeDirection.right, SnakeDirection.right, SnakeDirection.right],
    "player-2": [SnakeDirection.up, SnakeDirection.up, SnakeDirection.right],
  });
  game.start();

  game.advanceTurn();
  game.advanceTurn();
  game.advanceTurn();

  assert.equal(game.players[1].isAlive, true);
  assert.deepEqual(game.players[1].position, new GridPosition(3, 3));
});

test("eating a bean keeps the tail and eliminates a player that enters it", () => {
  const game = createGame(
    [
      player("player-1", 2, 3, SnakeDirection.right),
      player("player-2", 2, 1, SnakeDirection.up),
    ],
    [[new GridPosition(4, 3), new GridPosition(5, 3)], [], []],
  );
  registerPlayerDirections(game, {
    "player-1": [SnakeDirection.right, SnakeDirection.right, SnakeDirection.right],
    "player-2": [SnakeDirection.up, SnakeDirection.up, SnakeDirection.right],
  });
  game.start();

  game.advanceTurn();
  game.advanceTurn();
  game.advanceTurn();

  assert.equal(game.players[0].length, 3);
  assert.equal(game.players[1].isAlive, false);
  assert.equal(game.players[0].eliminatedPlayers, 1);
  assert.equal(game.players[0].isWinner, true);
});

test("bean generation excludes previous body cells and neighbors of each current head", () => {
  const configuration = new SnakeGameConfiguration();
  configuration.width = 9;
  configuration.height = 9;
  configuration.minimumBeansPerGeneration = 0;
  configuration.maximumBeansPerGeneration = 1;
  configuration.beanGenerationIntervalTurns = 1;
  configuration.beanGenerationMaxLimit = 10;
  configuration.players = [player("player-1", 2, 3, SnakeDirection.right)];
  const generator = new RecordingBeanGenerator([[new GridPosition(5, 3)]]);
  const game = new SnakeGame(configuration, null, generator);
  registerPlayerDirections(game, {
    "player-1": [
      SnakeDirection.right,
      SnakeDirection.right,
      SnakeDirection.right,
      SnakeDirection.right,
    ],
  });
  game.start();

  const startCells = generator.calls[0].emptyCellKeys;
  for (const key of ["1,3", "3,3", "2,2", "2,4"]) {
    assert.equal(startCells.has(key), false, `initial head neighbor ${key} is blocked`);
  }

  for (let turn = 0; turn < 4; turn += 1) {
    game.advanceTurn();
  }

  const fourthTurnCall = generator.calls.find((call) => call.turnNumber === 4);
  assert.ok(fourthTurnCall);
  assert.equal(fourthTurnCall.emptyCellKeys.has("4,3"), false);
  for (const key of ["5,3", "7,3", "6,2", "6,4"]) {
    assert.equal(
      fourthTurnCall.emptyCellKeys.has(key),
      false,
      `head neighbor ${key} is blocked`,
    );
  }
});

test("turn bean generation never exceeds the configured bean limit", () => {
  const configuration = new SnakeGameConfiguration();
  configuration.width = 9;
  configuration.height = 9;
  configuration.minimumBeansPerGeneration = 3;
  configuration.maximumBeansPerGeneration = 3;
  configuration.beanGenerationIntervalTurns = 2;
  configuration.beanGenerationMaxLimit = 3;
  configuration.players = [player("player-1", 2, 2, SnakeDirection.right)];
  const generator = new RecordingBeanGenerator([
    [
      new GridPosition(4, 2),
      new GridPosition(6, 6),
      new GridPosition(7, 6),
    ],
    [new GridPosition(5, 4), new GridPosition(5, 5)],
  ]);
  const game = new SnakeGame(configuration, null, generator);
  registerPlayerDirections(game, {
    "player-1": [SnakeDirection.right, SnakeDirection.right],
  });
  game.start();

  game.advanceTurn();
  game.advanceTurn();

  assert.equal(generator.calls[1].maximumCount, 1);
  assert.equal(game.beans.length, configuration.beanGenerationMaxLimit);
  assert.equal(game.beansGenerated, 4);
});

test("turn bean generation waits for the configured interval after a bean is eaten", () => {
  const configuration = new SnakeGameConfiguration();
  configuration.width = 9;
  configuration.height = 9;
  configuration.minimumBeansPerGeneration = 1;
  configuration.maximumBeansPerGeneration = 1;
  configuration.beanGenerationIntervalTurns = 3;
  configuration.beanGenerationMaxLimit = 10;
  configuration.players = [player("player-1", 2, 2, SnakeDirection.right)];
  const generator = new RecordingBeanGenerator([
    [new GridPosition(4, 2)],
    [new GridPosition(6, 6)],
  ]);
  const game = new SnakeGame(configuration, null, generator);
  registerPlayerDirections(game, {
    "player-1": [SnakeDirection.right, SnakeDirection.right, SnakeDirection.right],
  });
  game.start();

  game.advanceTurn();
  game.advanceTurn();
  assert.equal(generator.calls.length, 1);
  assert.equal(game.beans.length, 0);

  game.advanceTurn();

  assert.equal(generator.calls.length, 2);
  assert.equal(game.beans.length, 1);
  assert.equal(game.beansGenerated, 2);
});

test("turn bean generation responds to eating when the interval is zero", () => {
  const configuration = new SnakeGameConfiguration();
  configuration.width = 9;
  configuration.height = 9;
  configuration.minimumBeansPerGeneration = 1;
  configuration.maximumBeansPerGeneration = 1;
  configuration.beanGenerationIntervalTurns = 0;
  configuration.beanGenerationMaxLimit = 10;
  configuration.players = [player("player-1", 2, 2, SnakeDirection.right)];
  const generator = new RecordingBeanGenerator([
    [new GridPosition(4, 2)],
    [new GridPosition(6, 6)],
  ]);
  const game = new SnakeGame(configuration, null, generator);
  registerPlayerDirections(game, {
    "player-1": [SnakeDirection.right, SnakeDirection.right],
  });
  game.start();

  game.advanceTurn();
  game.advanceTurn();

  assert.equal(generator.calls.length, 2);
  assert.equal(game.beans.length, 1);
  assert.equal(game.beansGenerated, 2);
});

test("the unique longest player survives a head-on collision", () => {
  const game = createGame(
    [
      player("player-1", 2, 2, SnakeDirection.right),
      player("player-2", 5, 5, SnakeDirection.down),
    ],
    [[new GridPosition(4, 2)], []],
  );
  registerPlayerDirections(game, {
    "player-1": [SnakeDirection.right, SnakeDirection.right, SnakeDirection.right],
    "player-2": [SnakeDirection.down, SnakeDirection.down, SnakeDirection.down],
  });
  game.start();

  game.advanceTurn();
  game.advanceTurn();
  game.advanceTurn();

  assert.equal(game.players[0].length, 2);
  assert.equal(game.players[0].isAlive, true);
  assert.equal(game.players[0].eliminatedPlayers, 1);
  assert.equal(game.players[1].isAlive, false);
  assert.equal(game.isGameOver, true);
});

test("eliminates every player when the longest collision length is tied", () => {
  const game = createGame([
    player("player-1", 2, 2, SnakeDirection.right),
    player("player-2", 4, 2, SnakeDirection.left),
  ]);
  const output = new SnakeGameOutput();
  game.registerOutput(output);
  const eliminatedEvents = [];
  output.subscribe(SnakeReplayEventType.playerEliminated, (event) => {
    eliminatedEvents.push(event);
  });
  registerPlayerDirections(game, {
    "player-1": [SnakeDirection.right],
    "player-2": [SnakeDirection.left],
  });
  game.start();

  game.advanceTurn();

  assert.equal(game.players.every((snapshot) => !snapshot.isAlive), true);
  assert.equal(game.players.some((snapshot) => snapshot.isWinner), false);
  assert.equal(game.isGameOver, true);
  assert.equal(eliminatedEvents.length, 2);
  assert.equal(
    eliminatedEvents.every((event) => (
      event.eliminationReason === SnakeEliminationReason.headCollision
    )),
    true,
  );
});

test("serializes and replays turn inputs, results, and generated bean positions", () => {
  const game = createGame([
    player("player-1", 2, 2, SnakeDirection.right),
    player("player-2", 7, 7, SnakeDirection.left),
  ], [[new GridPosition(4, 2)], [new GridPosition(6, 2)]]);
  registerPlayerDirections(game, {
    "player-1": [
      SnakeDirection.right,
      SnakeDirection.right,
      SnakeDirection.right,
    ],
    "player-2": [
      SnakeDirection.left,
      SnakeDirection.left,
      SnakeDirection.left,
    ],
  });
  game.start();
  for (let turn = 0; turn < 3; turn += 1) {
    game.advanceTurn();
  }

  const serializer = new NativeJsonSerializer();
  const dataset = SnakeReplayDataset.fromJson(
    game.exportReplayDataset().toJson(serializer),
    serializer,
  );
  assert.deepEqual(
    dataset.initialBeans.map(({ x, y }) => ({ x, y })),
    [{ x: 4, y: 2 }],
  );
  assert.deepEqual(
    dataset.turns[0].playerTurns.map(({ playerId, direction, toX, toY }) => ({
      playerId,
      direction,
      toX,
      toY,
    })),
    [
      {
        playerId: "player-1",
        direction: SnakeDirection.right,
        toX: 3,
        toY: 2,
      },
      {
        playerId: "player-2",
        direction: SnakeDirection.left,
        toX: 6,
        toY: 7,
      },
    ],
  );
  assert.deepEqual(
    dataset.turns[1].beans.map(({ x, y }) => ({ x, y })),
    [{ x: 6, y: 2 }],
  );
  assert.equal(dataset.events.some((event) => (
    event.type === SnakeReplayEventType.beanGenerated
      && event.turnNumber === 2
      && event.x === 6
      && event.y === 2
  )), true);

  const replay = SnakeGame.createReplay(dataset);
  replay.start();
  assert.deepEqual(
    replay.beans.map(({ x, y }) => ({ x, y })),
    dataset.initialBeans.map(({ x, y }) => ({ x, y })),
  );
  for (let turn = 0; turn < dataset.turns.length; turn += 1) {
    replay.advanceTurn();
    assert.equal(replay.turnCount, turn + 1);
    assert.deepEqual(
      replay.beans.map(({ x, y }) => ({ x, y })),
      dataset.turns[turn].beans.map(({ x, y }) => ({ x, y })),
    );
    assert.deepEqual(
      replay.players.map(({ playerId, position, direction, health }) => ({
        playerId,
        position: { x: position.x, y: position.y },
        direction,
        health,
      })),
      dataset.turns[turn].players.map(({ playerId, x, y, direction, health }) => ({
        playerId,
        position: { x, y },
        direction,
        health,
      })),
    );
  }
});

test("broadcasts and replays important events with turn, health, cause, and winners", () => {
  const configuration = new SnakeGameConfiguration();
  configuration.width = 9;
  configuration.height = 9;
  configuration.minimumBeansPerGeneration = 0;
  configuration.maximumBeansPerGeneration = 2;
  configuration.beanGenerationIntervalTurns = 0;
  configuration.beanGenerationMaxLimit = 10;
  configuration.maximumHealth = 6;
  configuration.beanHealthRestore = 3;
  configuration.healthCostPerTurn = 1;
  configuration.players = [
    player("player-1", 2, 2, SnakeDirection.right),
    player("player-2", 6, 6, SnakeDirection.left),
  ];
  const game = new SnakeGame(
    configuration,
    null,
    new PlannedBeanGenerator([[new GridPosition(4, 2)], []]),
  );
  registerPlayerDirections(game, {
    "player-1": [
      SnakeDirection.right,
      SnakeDirection.right,
      SnakeDirection.up,
      SnakeDirection.up,
      SnakeDirection.up,
      SnakeDirection.up,
    ],
    "player-2": Array(6).fill(SnakeDirection.left),
  });
  const output = new SnakeGameOutput();
  game.registerOutput(output);
  const eatenEvents = [];
  const eliminatedEvents = [];
  const endedEvents = [];
  output.subscribe(SnakeReplayEventType.playerAteBean, (event) => {
    eatenEvents.push(event);
  });
  output.subscribe(SnakeReplayEventType.playerEliminated, (event) => {
    eliminatedEvents.push(event);
  });
  output.subscribe(SnakeReplayEventType.gameEnded, (event) => {
    endedEvents.push(event);
  });

  game.start();
  while (!game.isGameOver) {
    game.advanceTurn();
  }

  assert.equal(eatenEvents.length, 1);
  assert.equal(eatenEvents[0].turnNumber, 2);
  assert.deepEqual(eatenEvents[0].position, new GridPosition(4, 2));
  assert.equal(eatenEvents[0].healthRestored, 2);
  assert.equal(eliminatedEvents.length, 1);
  assert.equal(eliminatedEvents[0].turnNumber, 6);
  assert.equal(eliminatedEvents[0].eliminationReason, SnakeEliminationReason.wallCollision);
  assert.equal(endedEvents.length, 1);
  assert.equal(endedEvents[0].turnNumber, 6);
  assert.deepEqual(endedEvents[0].winnerPlayerIds, ["player-1"]);

  const serializer = new NativeJsonSerializer();
  const json = game.exportReplayDataset().toJson(serializer);
  const jsonObject = JSON.parse(json);
  assert.equal(Object.keys(jsonObject).at(-1), "importantEvents");
  assert.deepEqual(
    jsonObject.importantEvents.map(({ type, turnNumber }) => ({ type, turnNumber })),
    [
      { type: SnakeReplayEventType.playerAteBean, turnNumber: 2 },
      { type: SnakeReplayEventType.playerEliminated, turnNumber: 6 },
      { type: SnakeReplayEventType.gameEnded, turnNumber: 6 },
    ],
  );
  assert.equal(jsonObject.importantEvents[0].healthRestored, 2);
  assert.equal(
    jsonObject.importantEvents[1].eliminationReason,
    SnakeEliminationReason.wallCollision,
  );
  assert.deepEqual(jsonObject.importantEvents[2].winnerPlayerIds, ["player-1"]);

  const dataset = SnakeReplayDataset.fromJson(json, serializer);
  dataset.importantEvents = "ignored by playback";
  const replay = SnakeGame.createReplay(dataset);
  const replayOutput = new SnakeGameOutput();
  replay.registerOutput(replayOutput);
  const replayedEvents = [];
  for (const eventType of [
    SnakeReplayEventType.playerAteBean,
    SnakeReplayEventType.playerEliminated,
    SnakeReplayEventType.gameEnded,
  ]) {
    replayOutput.subscribe(eventType, (event) => {
      replayedEvents.push({ eventType, event });
    });
  }
  replay.start();
  while (!replay.isGameOver) {
    replay.advanceTurn();
  }

  assert.equal(replayedEvents.length, 3);
  assert.equal(replayedEvents[0].event.healthRestored, 2);
  assert.equal(
    replayedEvents[1].event.eliminationReason,
    SnakeEliminationReason.wallCollision,
  );
  assert.deepEqual(replayedEvents[2].event.winnerPlayerIds, ["player-1"]);
});

test("SnakeGame does not inherit SnakeGameOutput and supports unrestricted multiple Output registrations", () => {
  const game = createGame(
    [
      player("player-1", 2, 2, SnakeDirection.right),
      player("player-2", 6, 7, SnakeDirection.left),
    ],
    [[new GridPosition(4, 2)], []],
  );
  assert.equal(game instanceof SnakeGameOutput, false);

  const outputBeforeStart = new SnakeGameOutput();
  assert.throws(() => outputBeforeStart.width, /尚未注册/);

  const sub1 = game.registerOutput(outputBeforeStart);
  assert.equal(outputBeforeStart.isRegistered, true);
  assert.equal(outputBeforeStart.width, 9);
  assert.equal(outputBeforeStart.height, 9);
  assert.equal(outputBeforeStart.isGameStarted, false);

  const eventsFromFirst = [];
  outputBeforeStart.subscribe(SnakeReplayEventType.gameStarted, (event) => {
    eventsFromFirst.push(event);
  });

  registerPlayerDirections(game, {
    "player-1": [SnakeDirection.right, SnakeDirection.right, SnakeDirection.right],
    "player-2": [SnakeDirection.left, SnakeDirection.left, SnakeDirection.up],
  });
  game.start();

  const outputAfterStart = new SnakeGameOutput();
  game.registerOutput(outputAfterStart);
  const eventsFromSecond = [];
  outputAfterStart.subscribe(SnakeReplayEventType.playerAteBean, (event) => {
    eventsFromSecond.push(event);
  });

  game.advanceTurn();
  game.advanceTurn();

  assert.equal(eventsFromFirst.length, 1);
  assert.equal(eventsFromSecond.length, 1);
  assert.equal(outputBeforeStart.turnCount, 2);
  assert.equal(outputAfterStart.turnCount, 2);
  assert.equal(outputAfterStart.beansEaten, 1);
  assert.equal(outputAfterStart.players[0].length, 2);

  sub1.cancel();
  assert.equal(outputBeforeStart.isRegistered, false);
  assert.throws(() => outputBeforeStart.turnCount, /尚未注册/);

  const otherGame = createGame([player("player-1", 2, 2, SnakeDirection.right)]);
  assert.throws(() => otherGame.registerOutput(outputAfterStart), /已经注册/);

  assert.equal(game.unregisterOutput(outputAfterStart), true);
  otherGame.registerOutput(outputAfterStart);
  assert.equal(outputAfterStart.isRegistered, true);

  game.advanceTurn();
  assert.equal(game.isGameOver, true);
  const outputAfterGameOver = new SnakeGameOutput();
  game.registerOutput(outputAfterGameOver);
  assert.equal(outputAfterGameOver.isGameOver, true);
  assert.equal(outputAfterGameOver.turnCount, 3);
});

test("registerInput validates target player position existence and manages player input lifecycle", () => {
  const game = createGame([
    player("player-1", 2, 2, SnakeDirection.right),
    player("player-2", 6, 6, SnakeDirection.left),
  ]);

  assert.throws(
    () => game.registerInput("player-3", new PlayerDirectionInput(SnakeDirection.up)),
    RangeError,
  );
  assert.throws(
    () => game.registerInput(2, new PlayerDirectionInput(SnakeDirection.up)),
    RangeError,
  );
  assert.throws(
    () => game.registerInput(-1, new PlayerDirectionInput(SnakeDirection.up)),
    RangeError,
  );

  const p1Sub = game.registerInput(0, new PlayerDirectionInput(SnakeDirection.right));
  assert.equal(game.hasRegisteredInput("player-1"), true);
  assert.equal(game.hasRegisteredInput("player-2"), false);

  game.start();
  assert.throws(() => game.advanceTurn(), /尚未注册/);
  assert.equal(game.turnCount, 0);

  game.registerInput("player-2", new PlayerDirectionInput(SnakeDirection.left));
  game.advanceTurn();
  assert.equal(game.turnCount, 1);

  p1Sub.cancel();
  assert.equal(game.hasRegisteredInput("player-1"), false);
  assert.throws(() => game.advanceTurn(), /尚未注册/);
});

test("SnakeGameBotContainer registers a bot with its player number and output", () => {
  const game = createGame(
    [
      player("player-1", 2, 2, SnakeDirection.right),
      player("player-2", 3, 2, SnakeDirection.up),
    ],
    [[new GridPosition(4, 4)], []],
  );

  const bot = new SnakeGameBotExample();
  const container = new SnakeGameBotContainer(bot);
  assert.equal(container instanceof SnakeGameInput, true);
  assert.equal(container.output instanceof SnakeGameOutput, true);
  assert.throws(() => new SnakeGameBotContainer({ getDirection() {} }), /ISnakeGameBot/);
  assert.throws(() => new ISnakeGameBot().getDirection(), /实现 getDirection/);
  assert.throws(() => container.registerToGame(game, "missing-player"), RangeError);
  assert.equal(container.isRegistered, false);
  assert.equal(bot.isRegistered, false);
  assert.equal(container.output.isRegistered, false);

  const botRegistration = container.registerToGame(game, "player-1");
  game.registerInput("player-2", new PlayerDirectionInput([SnakeDirection.up]));
  assert.equal(container.isRegistered, true);
  assert.equal(bot.isRegistered, true);
  assert.equal(bot.playerNumber, 1);
  assert.equal(bot.output, container.output);
  assert.equal(game.hasRegisteredInput("player-1"), true);

  game.start();
  game.advanceTurn();

  assert.equal(bot.output.turnCount, 1);
  assert.equal(bot.output.players[0].direction, SnakeDirection.up);
  assert.deepEqual(bot.output.players[0].position, new GridPosition(2, 3));

  botRegistration.cancel();
  assert.equal(container.isRegistered, false);
  assert.equal(bot.isRegistered, false);
  assert.equal(container.output.isRegistered, false);
  assert.equal(game.hasRegisteredInput("player-1"), false);
});

test("SnakeGameBotContainer passes the correct one-based player number", () => {
  const game = createGame([
    player("player-1", 1, 1, SnakeDirection.up),
    player("player-2", 4, 4, SnakeDirection.left),
  ]);
  const bot = new SnakeGameBotExample();
  const container = new SnakeGameBotContainer(bot);
  const botRegistration = container.registerToGame(game, 1);
  game.registerInput("player-1", new PlayerDirectionInput([SnakeDirection.up]));
  game.start();
  game.advanceTurn();

  assert.equal(bot.playerNumber, 2);
  assert.equal(bot.output.players[1].isAlive, true);

  botRegistration.cancel();
});

test("SnakeGameBotExample avoids moving into a wall", () => {
  const game = createGame([
    player("player-1", 1, 2, SnakeDirection.left),
  ]);
  const container = new SnakeGameBotContainer(new SnakeGameBotExample());
  container.registerToGame(game, 0);
  game.start();
  game.advanceTurn();

  assert.equal(game.players[0].isAlive, true);
  assert.equal(game.players[0].direction, SnakeDirection.up);
  assert.deepEqual(game.players[0].position, new GridPosition(1, 3));
});
