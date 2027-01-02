import { roundMaps as editMaps } from '../../shared/tournament_rounds.js';
import { mapName } from './ra2_rule_editor.js';
export { seriesEditor, swissEditor } from '../../shared/tournament_rounds.js';

/** 特殊玩法的限定名称也显示在逐轮选图中。 */
export function roundMaps(pool, stage, entrants, inventory, validate) {
  return editMaps(pool, stage, entrants, inventory?.map(map => ({ id: map.id, title: mapName(map) })), validate);
}
