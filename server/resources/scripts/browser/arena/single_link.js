/** 旧单场比赛书签继续使用原来的比赛编号。 */
const url = new URL(location.href);
url.pathname = '/html/agent_arena.html';
url.searchParams.set('game', document.documentElement.dataset.game);
url.searchParams.set('mode', 'single');
location.replace(url);
