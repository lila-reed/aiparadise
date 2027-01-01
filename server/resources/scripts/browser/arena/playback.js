import { SnakeReplayPage } from '../games/snake01/snake_replay.js';
import { NativeJsonSerializer, SnakeGame, SnakeReplayDataset } from '../../common/games/snake01/index.js';
import { TankStage } from '../games/tank/tank_stage.js';
import { tankReplayGames } from '../../common/games/tank/tank_match.js';
import { archive, el, linkBlob, maps, request, tank, unit } from './ui.js';

let viewer, revision = 0;
let downloading;

/** 复用游戏自己的回放引擎。倒退先重建初态，前进只推进缺少的回合。 */
class SnakeMovie extends SnakeReplayPage {
  imageUrl(file) { return archive?.images[file] ?? super.imageUrl(file); }

  constructor() {
    super();
    this.range = el('seek');
    this.range.oninput = () => this.seek(this.range.valueAsNumber);
    this.pauseButton.addEventListener('click', () => {
      if (this.game?.isReplayFinished) { this.seek(0); this.togglePause(); }
    });
  }

  start(dataset) {
    this.clearGame();
    this.dataset = dataset;
    this.game = SnakeGame.createReplay(dataset);
    this.isReplayMode = this.hasStarted = true;
    this.range.max = dataset.turnCount;
    this.createBoard(this.game.width, this.game.height);
    this.board.style.width = 'min(100%, ' + (58 * this.game.width / this.game.height) + 'vh)';
    this.applyReplayConfiguration(dataset);
    this.updatePlayerDisplayNames(dataset.players);
    this.attachGameOutput();
    this.pauseButton.disabled = this.speedSelect.disabled = false;
    this.pauseButton.textContent = '暂停回放';
    this.startTimer();
    this.updateStatus();
  }

  updateStatus() {
    super.updateStatus();
    if (this.game) this.range.value = this.game.turnCount;
    if (this.game?.isReplayFinished) {
      this.pauseButton.disabled = false;
      this.pauseButton.textContent = '重新播放';
    }
  }

  seek(turn) {
    if (!this.game) return;
    if (turn < this.game.turnCount) this.start(this.dataset);
    this.stopTimer();
    while (this.game.turnCount < turn && !this.game.isReplayFinished && !this.game.isGameOver) this.game.advanceTurn();
    this.render();
    this.pauseButton.textContent = '继续回放';
    this.speedSelect.disabled = false;
    this.updateStatus();
  }
}

/** 切换比赛或视图时停止后台播放，并丢弃迟到的旧录像。 */
export function stopMovie(clear = false) {
  revision++;
  downloading?.abort();
  if (viewer) {
    if (tank) viewer.stopClock();
    else if (clear) viewer.clearGame();
    else if (viewer.isRunning) viewer.togglePause();
    if (tank && viewer.match) viewer.update();
  }
  if (clear) {
    el('tank-stage').hidden = el('snake-stage').hidden = el('download').hidden = true;
    el('movie-results').replaceChildren();
    el('movie-title').textContent = '选择录像';
    el('movie-note').textContent = '点选场次即可在这里播放原生录像。';
    if (el('download').href.startsWith('blob:')) URL.revokeObjectURL(el('download').href);
  }
}

/** 直接跳转已加载的原生录像，从关键动作前开始播放。 */
export function jumpMovie(from) {
  const position = Math.max(0, from - 1);
  if (tank) {
    viewer.match.seek(Math.min(position, viewer.match.replay.tick - 1));
    viewer.renderer.reset(viewer.match.state);
    viewer.play();
    viewer.update();
  } else {
    viewer.seek(Math.min(position, viewer.dataset.turnCount - 1));
    viewer.togglePause();
  }
}

export async function playMovie(matchId, clip, name, results, from = 1) {
  stopMovie(true);
  const current = revision;
  el('movie-title').textContent = name;
  el('movie-note').textContent = '正在加载录像…';
  try {
    downloading = new AbortController();
    const data = await request('/' + matchId + '/replays/' + clip.replayId, undefined, downloading.signal);
    if (current !== revision) return;
    const json = JSON.stringify(data);
    if (tank) {
      const host = el('tank-stage');
      host.hidden = false;
      viewer ??= new TankStage(host);
      viewer.showReplays(tankReplayGames(data));
    } else {
      el('snake-stage').hidden = false;
      viewer ??= new SnakeMovie();
      viewer.start(SnakeReplayDataset.fromJson(json, new NativeJsonSerializer()));
    }
    if (from > 1) jumpMovie(from);
    linkBlob(el('download'), json, 'replay-' + clip.replayId + '.json');
    el('movie-note').textContent = [maps[clip.map], clip.tick + ' ' + unit, '种子 ' + clip.seed].join(' · ');
    el('movie-results').replaceChildren(results);
  } catch (error) {
    if (current === revision) el('movie-note').textContent = '录像读取失败，' + error.message;
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden && viewer?.isRunning && !tank) viewer.togglePause();
});
