import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createMahjongRules, getMahjongVariants, getMahjongVariantDisplay, MAHJONG_FAN_NAMES } from '../../resources/scripts/common/games/mahjong/mahjong_rules.js';
import {
  MAHJONG_DEFAULT_VARIANT,
  MAHJONG_DEFAULT_PLAYER_IDS,
  MAHJONG_KONG_TYPES,
  MAHJONG_REPLAY_DEAL,
  MahjongAction,
  MahjongFan,
  MahjongHandKind,
  MahjongKongPayer,
  MahjongPhase,
  MahjongScoreMode,
  MahjongTileFamily,
  MahjongWinPolicy
} from '../../resources/scripts/common/games/mahjong/mahjong_constants.js';
import {
  createWall,
  isFlower,
  isHonor,
  isSuited,
  isTerminal,
  tileKinds
} from '../../resources/scripts/common/games/mahjong/mahjong_tiles.js';

test('basic and Datong rule defaults are normalized', () => {
  assert.equal(MAHJONG_DEFAULT_VARIANT, 'basic');
  assert.deepEqual(getMahjongVariants(), ['basic', 'datong', 'sichuan', 'riichi', 'wuhan', 'dongbei']);
  assert.deepEqual(getMahjongVariantDisplay('basic'), {
    icon: '東', name: '基础麻将', description: '经典规则 · 一炮多响'
  });
  assert.deepEqual(getMahjongVariantDisplay('datong'), {
    icon: '中', name: '大同麻将', description: '宝牌 · 亮字补牌'
  });
  assert.deepEqual(getMahjongVariantDisplay('oldReplayVariant'), {
    icon: '牌', name: 'oldReplayVariant', description: ''
  });
  assert.equal(MahjongWinPolicy.Multiple, 'multiple');
  assert.equal(MahjongKongPayer.Source, 'source');
  assert.equal(MahjongAction.DeclareReady, 'declareReady');
  assert.equal(MahjongPhase.Response, 'response');
  assert.equal(MahjongTileFamily.Honor, 'honor');
  assert.equal(MahjongHandKind.Standard, 'standard');
  assert.deepEqual(MAHJONG_DEFAULT_PLAYER_IDS, ['east', 'south', 'west', 'north']);
  assert.deepEqual(MAHJONG_KONG_TYPES, ['exposedKong', 'concealedKong', 'addedKong']);
  assert.equal(MAHJONG_REPLAY_DEAL, 'deal');
  assert.equal(MahjongFan.pureFlush, 'pureFlush');
  assert.equal(Object.isFrozen(MahjongFan), true);
  const basic = createMahjongRules();
  assert.equal(basic.reserveTiles, 8);
  assert.equal(basic.dealerRounds, 3);
  assert.equal(basic.baseScoreMultiplier, 10);
  assert.equal(basic.discardSourceLossMultiplier, 1);
  assert.equal(basic.discardOtherLossMultiplier, 0);
  assert.equal(basic.selfDrawLossMultiplier, 1);
  assert.equal(basic.includeHonors, true);
  assert.equal(basic.includeFlowers, false);
  assert.equal(basic.fan.thirteenOrphans, 4);
  assert.equal(basic.fan.exposedKong, 0);

  const datong = createMahjongRules('datong');
  assert.equal(datong.useWildTile, true);
  assert.equal(datong.winPolicy, 'nearest');
  assert.equal(datong.baseScoreMultiplier, 10);
  assert.equal(datong.kongPayments.exposedKong.amount, 2);
  assert.equal(datong.kongPayments.exposedKong.payer, 'all');
  assert.deepEqual(datong.kongPayments.honorBank, { amount: 0, payer: 'all', dealerDouble: true });
  assert.equal(datong.kongPayments.addedKong.amount, 4);
  assert.equal(datong.kongPayments.addedKong.payer, 'source');
  assert.equal(datong.kongPayments.concealedKong.dealerDouble, true);
});

test('四川预设使用三门数牌、可独立覆盖的开局与结算规则', () => {
  const rules = createMahjongRules('sichuan');
  assert.deepEqual(getMahjongVariantDisplay('sichuan'), {
    icon: '川', name: '四川麻将', description: '换三张 · 定缺 · 血战到底',
  });
  assert.equal(createWall(rules).length, 108);
  assert.ok(createWall(rules).every(isSuited));
  assert.equal(rules.reserveTiles, 0);
  for (const key of ['allowReady', 'allowChi', 'useWildTile', 'dealerBonus']) assert.equal(rules[key], false, key);
  for (const key of ['exchangeThree', 'requireMissingSuit', 'continueAfterWin', 'firstWinnerDeals',
    'passWinRestriction', 'kongAfterDrawOnly', 'kongDrawFromFront', 'checkReady', 'refundUnreadyKongs', 'doublePerFan']) {
    assert.equal(rules[key], true, key);
    assert.equal(createMahjongRules()[key], false, key);
    assert.equal(createMahjongRules('datong')[key], false, key);
  }
  assert.equal(rules.fanLimit, 3);
  assert.equal(rules.selfDrawBonus, 1);
  assert.equal(rules.flowerPigPenalty, 16);
  assert.equal(rules.kongDiscardPolicy, 'transfer');
  assert.deepEqual(Object.fromEntries(Object.entries(rules.fan).filter(([, value]) => value)), {
    pureFlush: 2, sevenPairs: 2, allPungs: 1, root: 1, goldenHook: 1,
    kongFlower: 1, kongDiscard: 1, robKong: 1, lastTileDraw: 1, lastTileDiscard: 1,
  });
  assert.deepEqual(createMahjongRules('basic', rules), rules);
  assert.equal(createMahjongRules('sichuan', { exchangeThree: false }).requireMissingSuit, true);
});

test('区域预设可按完整规则快照恢复，开门和计分选项互不影响', () => {
  for (const [variant, name, mode] of [
    ['riichi', '日本麻将', MahjongScoreMode.Riichi],
    ['wuhan', '武汉麻将', MahjongScoreMode.Mouth],
    ['dongbei', '东北麻将', MahjongScoreMode.Fan],
  ]) {
    const rules = createMahjongRules(variant);
    assert.equal(getMahjongVariantDisplay(variant).name, name);
    assert.equal(rules.scoreMode, mode);
    assert.equal(createWall(rules).length, 136);
    assert.equal(rules.winPolicy, MahjongWinPolicy.Nearest);
    assert.deepEqual(createMahjongRules('basic', rules), rules);
    assert.equal(Object.hasOwn(rules, 'display'), false);
  }
  assert.equal(createMahjongRules('riichi', { openTanyao: false }).initialPoints, 30000);
  assert.equal(createMahjongRules('wuhan', { perMeldFan: true, maxWildForSmallWin: 0 }).require258Pair, true);
  const custom = createMahjongRules('dongbei', { requirePung: false, kongPayments: { windKong: { amount: 5 } } });
  assert.equal(custom.requireOpen, true);
  assert.equal(custom.kongPayments.windKong.amount, 5);
  assert.equal(custom.kongPayments.dragonKong.amount, 0);
  assert.equal(createMahjongRules('dongbei').kongPayments.windKong.amount, 0);
});

test('拒绝不兼容的特殊杠、王牌、花色和越界的房间参数', () => {
  for (const overrides of [
    { reserveTiles: 13 }, { includeFlowers: true }, { includeHonors: false }, { kongDrawFromFront: true },
    { useWildTile: true }, { winPolicy: 'multiple' }, { windKong: true }, { selfDrawEnd: 1 },
    { requireMissingSuit: true }, { continueAfterWin: true }, { firstWinnerDeals: true },
  ]) assert.throws(() => createMahjongRules('riichi', overrides), /立直/);
  assert.throws(() => createMahjongRules('sichuan', { requireAllSuits: true }), /三门齐/);
  assert.throws(() => createMahjongRules('basic', { wildFromNext: true }), /宝牌/);
  assert.throws(() => createMahjongRules('dongbei', { redCenterKong: true }), /特殊字牌杠/);
  assert.throws(() => createMahjongRules('dongbei', { includeHonors: false }), /特殊字牌杠/);
  for (const field of ['maxWildForSmallWin', 'selfDrawEnd']) {
    for (const n of [-1, 0.5, 5, '2']) assert.throws(() => createMahjongRules('wuhan', { [field]: n }), new RegExp(field));
  }
  for (const [field, value] of Object.entries({
    scoreMode: 'other', allowDelayedAddedKong: 'true', openTanyao: 1, repeatBonus: 1,
    initialPoints: -1, paymentLimit: Infinity, closedPayerDouble: null,
  })) assert.throws(() => createMahjongRules('basic', { [field]: value }), new RegExp(field));
});

test('拒绝互相冲突的出牌、预留、计分与开局配置', () => {
  assert.throws(() => createMahjongRules('sichuan', { useWildTile: true }), /预留/);
  assert.throws(() => createMahjongRules('datong', { requireMissingSuit: true }), /定缺/);
  for (const invalid of [-1, 1.5, 31, '3']) {
    assert.throws(() => createMahjongRules('basic', { fanLimit: invalid }), /fanLimit/);
  }
  for (const [field, value] of Object.entries({
    exchangeThree: 1, requireMissingSuit: null, continueAfterWin: 'false', flowerPigPenalty: -1,
    kongDiscardPolicy: 'other', selfDrawBonus: NaN, doublePerFan: 'yes',
  })) assert.throws(() => createMahjongRules('basic', { [field]: value }), new RegExp(field));
});

test('仅在 JSON 增加规则预设即可从主体创建玩法、抓牌和回放', async t => {
  const tempParent = path.resolve(tmpdir());
  const temporaryRoot = await mkdtemp(path.join(tempParent, 'mahjong-variants-'));
  assert.equal(path.dirname(temporaryRoot), tempParent);
  t.after(() => rm(temporaryRoot, { recursive: true, force: true }));
  const gameDirectory = path.join(temporaryRoot, 'resources', 'scripts', 'common', 'games');
  const configDirectory = path.join(temporaryRoot, 'resources', 'config');
  const gameSourceDirectory = fileURLToPath(new URL('../../resources/scripts/common/games/', import.meta.url));
  await cp(path.join(gameSourceDirectory, 'mahjong'), path.join(gameDirectory, 'mahjong'), { recursive: true });
  // 仅复制本游戏和共享代码，避免无意中依赖其他游戏模块。
  await cp(path.join(gameSourceDirectory, 'shared'), path.join(gameDirectory, 'shared'), { recursive: true });
  await mkdir(configDirectory, { recursive: true });
  const configuredRules = JSON.parse(await readFile(new URL('../../resources/config/mahjong_rules.json', import.meta.url), 'utf8'));
  configuredRules.variants.practice = {
    display: { icon: '🀄', name: '练习玩法', description: '临时测试预设' },
    allowChi: true, includeHonors: false, reserveTiles: 11
  };
  configuredRules.variants.badDisplay = {
    display: { icon: '牌', name: '坏配置', description: '', extra: 'rejected' }
  };
  await writeFile(path.join(configDirectory, 'mahjong_rules.json'), JSON.stringify(configuredRules));

  const { MahjongGame, MahjongPhase, getMahjongVariants: variants, getMahjongVariantDisplay: display } = await import(
    pathToFileURL(path.join(gameDirectory, 'mahjong/index.js')).href
  );
  assert.deepEqual(variants(), [...getMahjongVariants(), 'practice', 'badDisplay']);
  assert.deepEqual(display('practice'), { icon: '🀄', name: '练习玩法', description: '临时测试预设' });
  assert.deepEqual(display('notConfigured'), { icon: '牌', name: 'notConfigured', description: '' });
  assert.throws(() => display('badDisplay'), /variants\.badDisplay\.display/);
  const game = new MahjongGame({ variant: 'practice', random: () => 0.5 });
  game.start();
  assert.equal(game.phase, MahjongPhase.Discard);
  assert.equal(game.getState().remainingDraws, 44);
  const dataset = game.exportReplayDataset();
  assert.equal(dataset.actions[0].wall.length, 108);
  assert.equal(dataset.rules.allowChi, true);
  assert.equal(dataset.rules.allowReady, true);
  assert.equal(Object.hasOwn(dataset.rules, 'display'), false);
  const replay = MahjongGame.createReplay(dataset);
  assert.equal(replay.advanceReplay(), true);
  assert.deepEqual(replay.getState(0), { ...game.getState(0), isReplay: true, isReplayFinished: true });
});

test('Chinese fan names cover configurable fan ids and the fixed base fan', () => {
  const fanIds = Object.keys(createMahjongRules('basic').fan).sort();
  const { [MahjongFan.baseFan]: baseFanName, ...configurableNames } = MAHJONG_FAN_NAMES;
  assert.equal(baseFanName, '底番');
  assert.deepEqual(Object.keys(configurableNames).sort(), fanIds);
  assert.throws(() => createMahjongRules('basic', { fan: { [MahjongFan.baseFan]: 0 } }), /fan\.baseFan/);
  assert.equal(Object.isFrozen(MAHJONG_FAN_NAMES), true);
  assert.equal(MAHJONG_FAN_NAMES.pureTerminals, '清幺九');
  assert.equal(MAHJONG_FAN_NAMES.noTerminals, '断幺九');
  assert.equal(MAHJONG_FAN_NAMES.singlePairHand, '手把一');
  assert.equal(MAHJONG_FAN_NAMES.closedWaits, '对倒');
});

test('nested overrides preserve other defaults and allow normalized replay import', () => {
  const customized = createMahjongRules('datong', {
    dealerRounds: 2,
    baseScoreMultiplier: 1.5,
    fan: { selfDraw: 5 },
    kongPayments: { addedKong: { amount: 3 } }
  });
  assert.equal(customized.dealerRounds, 2);
  assert.equal(customized.baseScoreMultiplier, 1.5);
  assert.equal(customized.fan.selfDraw, 5);
  assert.equal(customized.fan.thirteenOrphans, 4);
  assert.deepEqual(customized.kongPayments.addedKong, {
    amount: 3,
    payer: 'source',
    dealerDouble: true
  });
  assert.deepEqual(createMahjongRules('datong', customized), customized);
  assert.equal(createMahjongRules('basic').fan.selfDraw, 3);
});

test('invalid variants and malformed rule fields are rejected', () => {
  assert.throws(() => createMahjongRules('unknown'), /Unknown Mahjong variant/);
  assert.throws(() => createMahjongRules('basic', { includeFlowers: 1 }), /includeFlowers/);
  assert.throws(() => createMahjongRules('basic', { reserveTiles: 17 }), /reserveTiles/);
  assert.throws(() => createMahjongRules('basic', { baseScoreMultiplier: -1 }), /baseScoreMultiplier/);
  assert.equal(createMahjongRules('basic', { discardOtherLossMultiplier: 2 }).discardOtherLossMultiplier, 2);
  assert.throws(() => createMahjongRules('basic', { discardOtherLossMultiplier: Infinity }), /discardOtherLossMultiplier/);
  assert.throws(() => createMahjongRules('basic', { dealerWinMultiplier: 2 }), /Unknown Mahjong rule field/);
  assert.throws(() => createMahjongRules('basic', { unknownRule: true }), /Unknown Mahjong rule field: unknownRule/);
  assert.throws(() => createMahjongRules('basic', { fan: { selfDraw: 4, injected: 100 } }), /fan\.injected/);
  assert.throws(() => createMahjongRules('basic', { fan: 4 }), /fan must be an object/);
  assert.throws(() => createMahjongRules('basic', { fan: { selfDraw: -1 } }), /fan\.selfDraw/);
  assert.throws(() => createMahjongRules('basic', {
    kongPayments: { exposedKong: { amount: 1, payer: 'nobody', dealerDouble: false } }
  }), /payer/);
});

test('prototype keys in replay overrides are rejected without changing result prototypes', () => {
  const poisonedOverrides = JSON.parse('{"__proto__":{"polluted":true}}');
  assert.throws(() => createMahjongRules('basic', poisonedOverrides), /Unknown Mahjong rule field: __proto__/);
  const nestedPoison = JSON.parse('{"fan":{"__proto__":{"polluted":true}}}');
  assert.throws(() => createMahjongRules('basic', nestedPoison), /fan\.__proto__/);
  const rules = createMahjongRules();
  assert.equal(Object.getPrototypeOf(rules), Object.prototype);
  assert.equal(Object.prototype.polluted, undefined);
});

test('tile faces and walls honor configuration boundaries', () => {
  const basic = createMahjongRules();
  assert.equal(tileKinds(basic).length, 34);
  assert.deepEqual(tileKinds(basic)[0], {
    tile: 0, family: 'suited', suit: 'characters', rank: 1, copies: 4
  });
  assert.deepEqual(tileKinds(basic).at(-1), {
    tile: 33, family: 'honor', suit: null, rank: null, name: 'white', copies: 4
  });
  assert.equal(createWall(basic).length, 136);

  const withoutHonors = createMahjongRules('basic', { includeHonors: false });
  assert.equal(tileKinds(withoutHonors).length, 27);
  assert.equal(createWall(withoutHonors).length, 108);
  assert.equal(createWall(withoutHonors).some(isHonor), false);

  const withFlowers = createMahjongRules('basic', { includeFlowers: true });
  const flowerWall = createWall(withFlowers);
  assert.equal(tileKinds(withFlowers).length, 42);
  assert.equal(flowerWall.length, 144);
  assert.equal(flowerWall.filter(isFlower).length, 8);
  assert.equal(flowerWall.filter(isHonor).length, 28);
});

test('tile classifiers use canonical numbered tile ids', () => {
  assert.equal(isSuited(0), true);
  assert.equal(isSuited(26), true);
  assert.equal(isSuited(27), false);
  assert.equal(isHonor(27), true);
  assert.equal(isHonor(33), true);
  assert.equal(isHonor(34), false);
  assert.equal(isFlower(34), true);
  assert.equal(isFlower(41), true);
  assert.equal(isTerminal(0), true);
  assert.equal(isTerminal(8), true);
  assert.equal(isTerminal(9), true);
  assert.equal(isTerminal(26), true);
  assert.equal(isTerminal(1), false);
  assert.equal(isTerminal(27), false);
});
