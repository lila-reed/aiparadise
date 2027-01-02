import { playerLabel } from '../shared/player_card.js';
import { AGENT_LAB_API } from '../../common/agent_lab_protocol.js';
import { ARENA_ROUTE } from '../../common/games/shared/arena.js';

/** 本机对战只接收版本标签和操作指令。源码在账号所属的服务器沙箱中执行。 */
export class ArenaChallenge {
  constructor(game, changed) {
    this.base = AGENT_LAB_API.root + '/' + ARENA_ROUTE + '/' + game;
    this.host = document.getElementById('challenge');
    this.archive = document.getElementById('challenge-match');
    this.version = document.getElementById('challenge-version');
    this.hint = document.getElementById('challenge-hint');
    this.game = game;
    this.profile = document.createElement('span');
    this.version.after(this.profile);
    this.changed = changed;
    this.archive.add(new Option('仅使用系统 Bot', ''));
    this.archive.onchange = () => {
      if (this.archive.value === 'more') {
        this.archive.value = this.current || '';
        void this.list();
      } else void this.choose(this.archive.value);
    };
    this.version.onchange = () => this.select();
    this.offset = 0;
    this.revision = 0;
    this.connection = 0;
    this.versions = [];
    const params = new URL(location.href).searchParams;
    this.direct = params.has('bot') && params.has('match');
    if (this.direct) void this.choose(params.get('match'), params.get('bot'));
    void this.list();
    window.addEventListener('pagehide', () => this.close());
  }

  async request(path, body, keepalive = false) {
    const result = await fetch(this.base + path, body === undefined ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), keepalive,
    });
    const data = await result.json().catch(() => null);
    if (!data || !result.ok) throw new Error(data?.error || '无法读取赛事');
    return data;
  }

  addMatch(id, name) {
    if (![...this.archive.options].some(o => o.value === id)) this.archive.add(new Option(name, id));
  }

  async list() {
    if (this.listing) return;
    this.listing = true;
    try {
      const { matches, hasMore } = await this.request('?offset=' + this.offset);
      this.archive.querySelector('[value="more"]')?.remove();
      for (const row of matches) this.addMatch(row.id, row.name + ' · ' + new Date(row.createdAt).toLocaleDateString());
      this.offset += matches.length;
      if (hasMore) this.archive.add(new Option('加载更早的比赛…', 'more'));
      this.host.hidden = !(this.offset || this.direct);
    } catch {
      // 未登录或未启用实验台时，保留独立游戏。
    } finally { this.listing = false; }
  }

  async choose(id, desired) {
    const rev = ++this.revision;
    this.current = id;
    this.selected = null;
    this.profile.replaceChildren();
    this.loading = Boolean(id);
    this.version.hidden = true;
    this.hint.textContent = id ? '正在读取参赛版本…' : '';
    if (!id) { this.changed(); return; }
    this.host.hidden = false;
    if (desired) {
      this.addMatch(id, '指定比赛');
      this.archive.value = id;
    }
    try {
      if (!/^[a-f0-9-]{36}$/i.test(id)) throw new Error('比赛编号无效');
      const { name, versions } = await this.request('/' + id + '/versions');
      if (rev !== this.revision) return;
      this.archive.selectedOptions[0].textContent = name;
      this.versions = versions.slice().reverse();
      this.version.replaceChildren(...this.versions.map(v => new Option(v.nickname + ' · ' + v.stage + ' (' + v.version + ')', v.version)));
      this.version.hidden = !versions.length;
      if (desired) this.version.value = desired;
      this.select();
    } catch (error) {
      if (rev === this.revision) this.hint.textContent = error.message + '，请选择其他比赛或系统 Bot。';
    } finally {
      if (rev === this.revision) this.loading = false;
    }
  }

  select() {
    this.selected = this.versions.find(v => v.version === this.version.value);
    this.profile.replaceChildren(...(this.selected ? [playerLabel(this.selected, this.game)] : []));
    this.hint.textContent = this.selected ? '将替换一名系统 Bot。暂停超过 90 秒需重新开局。' : '没有可用的封存版本，请重新选择。';
    this.changed();
  }

  lock(locked) { this.archive.disabled = this.version.disabled = locked; }

  /** 配置错误时显式报告，避免在用户选择挑战后悄悄换成系统 Bot。 */
  validate() {
    if (this.loading) throw new Error('正在加载参赛 Bot，请稍候');
    if (this.current && !this.selected) throw new Error(this.hint.textContent);
  }

  async open(seat, seed) {
    this.validate();
    if (!this.selected) return;
    if (seat < 0) throw new Error('请给参赛 Bot 留一个机器人席位');
    this.close();
    const rev = this.connection;
    const { id } = await this.request('/' + this.current + '/controllers', { version: this.selected.version, seat, seed });
    const path = '/controllers/' + id;
    if (rev !== this.connection) {
      void this.request(path, { close: true }, true).catch(() => {});
      return;
    }
    this.path = path;
  }

  async decide(snapshot) {
    if (!this.path) throw new Error('参赛 Bot 已断开，请重新开始');
    try { return (await this.request(this.path, { snapshot })).command; }
    catch { throw new Error('参赛 Bot 无法继续决策，可能连接中断或空闲超时。请重新开始。'); }
  }

  close() {
    ++this.connection;
    if (this.path) void this.request(this.path, { close: true }, true).catch(() => {});
    this.path = null;
  }
}
