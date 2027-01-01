import configuration from '../../../config/agents/ra2_knowledge.json' with { type: 'json' };

/** 可被检索的单条基础版红警 2 知识。 */
export interface Ra2KnowledgeEntry {
  id: string;
  title: string;
  aliases: string[];
  text: string;
}

/** 面向检索评分的字段权重，ID 和标题用于优先命中。 */
interface SearchableEntry {
  entry: Ra2KnowledgeEntry;
  id: string;
  title: string;
  aliases: string;
  text: string;
}

const ENTRIES = configuration.entries as Ra2KnowledgeEntry[];
const SEARCHABLE_ENTRIES: SearchableEntry[] = ENTRIES.map(entry => ({
  entry,
  id: normalize(entry.id),
  title: normalize(entry.title),
  aliases: normalize(entry.aliases.join(' ')),
  text: normalize(entry.text),
}));

/** 统一大小写和空白，保留中文短语的连续匹配能力。 */
function normalize(value: string) {
  return value.toLocaleLowerCase('zh-CN').normalize('NFKC').replace(/[\s\p{P}\p{S}]+/gu, ' ').trim();
}

/** 将查询拆为英文词和中文连续片段，同时生成中文相邻字对用于组合词查询。 */
function queryTerms(query: string) {
  const normalized = normalize(query);
  const chunks = normalized.match(/[\p{Script=Han}]+|[a-z0-9_]+/gu) ?? [];
  const terms = new Set<string>(chunks.filter(term => term.length > 1 || /^[a-z0-9_]+$/u.test(term)));
  for (const chunk of chunks) {
    if (!/^[\p{Script=Han}]+$/u.test(chunk)) continue;
    for (let index = 0; index < chunk.length - 1; index++) terms.add(chunk.slice(index, index + 2));
    if (chunk.length >= 3) terms.add(chunk);
  }
  return { normalized, terms: [...terms] };
}

/** 搜索基础版红警 2 知识，按短语、ID、别名、标题和正文相关度排序。 */
export function searchRa2Knowledge(query: string, limit = 5): { entries: { id: string; title: string; text: string }[] } {
  const { normalized, terms } = queryTerms(query);
  if (!normalized || terms.length === 0) return { entries: [] };
  const safeLimit = Number.isFinite(limit) ? Math.max(1, Math.min(12, Math.trunc(limit))) : 5;
  const ranked = SEARCHABLE_ENTRIES.map((item, index) => {
    let score = 0;
    if (item.id === normalized) score += 120;
    else if (item.id.includes(normalized)) score += 70;
    if (item.title.includes(normalized)) score += 55;
    if (item.aliases.includes(normalized)) score += 50;
    if (item.text.includes(normalized)) score += 22;
    for (const term of terms) {
      if (item.id.includes(term)) score += 18;
      if (item.title.includes(term)) score += 14;
      if (item.aliases.includes(term)) score += 12;
      if (item.text.includes(term)) score += 3;
    }
    return { item, index, score };
  }).filter(result => result.score > 0)
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .slice(0, safeLimit);
  return {
    entries: ranked.map(({ item }) => ({
      id: item.entry.id,
      title: item.entry.title,
      text: item.entry.text,
    })),
  };
}
