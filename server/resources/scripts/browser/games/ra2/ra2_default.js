import { threeStages } from '../../shared/competition_preset.js';

// 首次访问使用固定地图池，不随服务器新增地图改变抽取范围。
const MAPS = [
  `
    xmp32s8 xmp22s8:ww-ra2 xroulette xmp27t8
  `.trim().split(/\s+/),
  `
    xlostlake xmp06t2 xmp02t2 hillbtwn saharami xdustbowl xmp08t2 xmp14t2 xmp29u2
    xeb3 xmp11t2 xxmas xbarrel hidvally dunepatr xgrinder pcofdune bldfeud
    2peaks xhailmary xdeadman xnewhghts fight xtn01t2 xmp31s2 xtn04t2 xmp24t2
  `.trim().split(/\s+/),
  `
    xlostlake xmp11t2 xxmas xbarrel hidvally dunepatr xgrinder pcofdune bldfeud
    2peaks xhailmary xdeadman xnewhghts fight xtn01t2 xmp31s2 xtn04t2 xmp24t2
    xeb3 xmp29u2 xmp14t2 xmp08t2 xdustbowl saharami hillbtwn xmp06t2 xmp02t2
    topothehill xmp18s3 xkiller xbreak xmp09t3 xyuriplot xeb5 xvalley xamazon01
    xmp12s4 turfwar doubletrouble downtown austintx groundze xtower xnorest xrockets
    offensedefense xseaofiso xoceansid xtsunami xmp19t4 xround rushhr xarena xcarville
    facedown dryheat xshrapnel manhatta xmp03t4 xmp13s4 xmp01t4 isleofoades xinvasion
    sedonapass xhills nowimps ottersrevenge deathvalleygirl fourcorners xpacific xtanyas xmp34u4
    frstbite xeb1 xeb2 xeb4 xmp05t4 xmp16s4 xmp15s4 arena33forever xdisaster
    xmp23t4 xtn02s4 xmp33u4 dbltrbl xmp04t8 xmp07t4 xmp28u4 mountmoras tourofegypt
    xmp26s6 xbermuda xpotomac eastvsbest xmp25t6 xgoldst monumentvalley xkaliforn xmp20t6
    xmp17t6 bridgegap triplecrossed xmp30s6 xbayopigs xmp32s8 xmp27t8
  `.trim().split(/\s+/),
];
const MODS = ['ww:ra2', 'ww:official-maps', 'ap:connector', 'ww:yr'];

export function defaultTournament(server) {
  const enabled = new Set([...(server?.mods ?? []).map(mod => mod.id), ...(server?.maps ?? []).map(map => map.sourcePack)]);
  const mods = MODS.filter(id => !server?.available || enabled.has(id) || id === 'ww:ra2');
  const stages = threeStages().map((stage, index) => ({
    ...stage, mods: mods.slice(), maps: MAPS[index].slice(), gameMode: 'standard', maxTicks: 108000,
    timeoutRule: 'destroyed', ...(!index && { mapPlan: MAPS[index].slice() }),
  }));
  return { format: 'duel', series: 'stages', rounds: 1, trainingConcurrency: 4, playback: 'simulate',
    stages, mods, maps: stages[0].maps, slots: Array.from({ length: 8 }, () => ({ country: '?', position: -1 })) };
}
