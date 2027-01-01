/** 红警编程赛沿用 ra2remake 基础版国家编号，出生位在协议中从 0 开始。 */
export const RA2_GAME = 'ra2';
/** 组队杯赛只使用这一版已核实出生点的地图。 */
export const RA2_CUP_MAP = 'doubletrouble';
export const RA2_COUNTRIES = Object.freeze({
  '?': '随机国家', '?allies': '随机盟军', '?soviet': '随机苏军',
  yuricountry: '尤里', americans: '美国', alliance: '韩国', germans: '德国', french: '法国', british: '英国',
  russians: '苏俄', confederation: '古巴', africans: '利比亚', arabs: '伊拉克',
});
export const RA2_ALLIED_COUNTRIES = Object.freeze(['americans', 'alliance', 'germans', 'french', 'british']);
export const RA2_OPPONENTS = Object.freeze({ adaptive: '强力', vanguard: '突击', marshal: '发展', classic: '经典' });
export const RA2_RANDOM_POSITION = -1;
export const RA2_MAX_SEATS = 8;
export const RA2_REPLAY_VERSION = 1;
export const RA2_REPLAY_EXTENSION = '.rtsreplay';
export const RA2_TOOLS = Object.freeze({ knowledge: 'search_ra2_knowledge', review: 'read_ra2_replay' });
/** 采用真正的联机记录。场次上限未决记平，不纳入胜场。 */
export const RA2_RESULT = Object.freeze({ win: '胜', draw: '平', loss: '负' });
