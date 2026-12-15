import { DIRECTION, accountingDirection } from './bill_summary.js';
import { isBocRepayment, matchesBocTransaction } from './boc_match.js';
import { BILL_SOURCE, CURRENCY, MEITUAN_PAYMENT, MEITUAN_TRANSACTION } from './bill_sources.js';
export { BILL_SOURCE };

const INVALID_ORDER_ID_VALUES = new Set(['', '/', '-', '--', '---', '无', '暂无', '无订单号', 'null', 'undefined', 'n/a', 'na']);
const DATE_LENGTH = 10;
const MEITUAN_TIME_LAG_MS = 5000;
const MEITUAN_BANK_PARTY = /^(?:[（(]特约[）)])?美团$/;
const CARD_PATTERN = /([\u4e00-\u9fa5]+银行|招行|中行)(?:储蓄卡|借记卡|信用卡|贷记卡|银行卡)?\s*[（(]?\s*(?:尾号)?\s*(\d{4})(?!\d)/g;
const INACTIVE_STATUS = /失败|关闭|撤销|取消|处理中/;
const WITHDRAWAL_FEE = /^服务费\s*[:：]?\s*[¥￥]?\s*(\d+)(?:\.(\d{1,2}))?\s*元?$/;
const CENTS_PER_YUAN = 100;

/** 同一文件类型内部去重时忽略首尾空白和 Unicode 表示差异。 */
function normalizeField(value) {
  return String(value ?? '').trim().normalize('NFC');
}

/** 有效订单号按收支方向区分。银行流水用完整交易字段匹配，跨账期页码可能变化。 */
function getMergeKey(row, kind) {
  const orderId = normalizeField(row.orderId);
  if (!INVALID_ORDER_ID_VALUES.has(orderId.toLowerCase())) {
    return JSON.stringify([kind, 'order', orderId, normalizeField(row.direction), row.transactionType]);
  }
  const fields = Object.keys(row).filter(key => key !== 'pageNumber' && key !== 'orderId').sort();
  return JSON.stringify([kind, 'details', fields.map(key => [key, normalizeField(row[key])])]);
}

/** 本方银行卡按银行名和尾号匹配，不从对手账号、备注或订单号推断。 */
function cardKey(kind, row) {
  if (kind === BILL_SOURCE.CMB) {
    return /^\d{4}$/.test(row.accountLast4) ? BILL_SOURCE.CMB + row.accountLast4 : '';
  }
  const cards = [...(row.paymentMethod ?? '').matchAll(CARD_PATTERN)];
  if (cards.length !== 1) return '';
  const [, bank, tail] = cards[0];
  return (bank === '招行' ? BILL_SOURCE.CMB : bank === '中行' ? '中国银行' : bank) + tail;
}

/** 明确的钱包存取才可判为内部转账，返回预期的银行卡方向。普通转账、消费和还款沿用原方向。 */
function transferDirection({ kind, row }) {
  const { category, description, status } = row;
  if (/退款/.test(status)) return '';
  if (kind === BILL_SOURCE.WECHAT) {
    if (/^(零钱提现|零钱通转出(?:到银行卡)?)$/.test(category)) return DIRECTION.INCOME;
    if (/^(零钱充值|零钱通转入)$/.test(category)) return DIRECTION.EXPENSE;
  }
  if (kind === BILL_SOURCE.ALIPAY) {
    if (/^(余额提现|支付宝提现|提现)$/.test(category) ||
        (category === '账户存取' && /提现|转出到银行卡/.test(description)) ||
        /^余额宝[-－]?转出到银行卡/.test(description)) return DIRECTION.INCOME;
    if (/^(余额充值|支付宝充值|充值)$/.test(category) ||
        (category === '账户存取' && /充值|转入/.test(description)) ||
        /^(余额宝[-－]?转入|支付宝余额充值|银行卡转入余额)/.test(description)) return DIRECTION.EXPENSE;
  }
  return '';
}

/** 微信部分提现的账面金额含手续费，银行实际入账为扣费后的金额。 */
function withdrawalFee({ kind, row }) {
  if (kind !== BILL_SOURCE.WECHAT || row.category !== '零钱提现' || /退款/.test(row.status)) return 0;
  const match = WITHDRAWAL_FEE.exec(row.note);
  if (!match) return 0;
  const cents = Number(match[1]) * CENTS_PER_YUAN + Number((match[2] ?? '').padEnd(2, '0'));
  return cents < row.amountCents ? cents : 0;
}

/** 每一侧只记录唯一候选，遇到第二个候选后标为歧义。 */
function remember(matches, entry, candidate) {
  matches.set(entry, matches.has(entry) ? null : candidate);
}

/** 只连接互为唯一候选的两行。每轮独立计算候选，避免依赖文件或明细的排列顺序。 */
function pairUnique(left, right, accepts, combine) {
  const matches = new Map();
  for (const primary of left) {
    if (primary.absorbed || primary.matched) continue;
    for (const other of right) {
      if (other.absorbed || !accepts(primary, other)) continue;
      remember(matches, primary, other);
      remember(matches, other, primary);
    }
  }
  for (const primary of left) {
    const other = matches.get(primary);
    if (!other || matches.get(other) !== primary) continue;
    combine?.(primary, other);
    primary.origins.push(...other.origins);
    primary.matched = true;
    other.absorbed = true;
  }
}

/** 拆分组合支付，支持余额放在银行卡或第三方钱包之前或之后。 */
function paymentParts(row) {
  return (row.paymentMethod ?? '').split(/[+＋]/).map(part => part.trim());
}

/** 美团余额加银行卡只允许指定的还款差额匹配，即使两边恰好等额也不合并。 */
function matchesCardAmount(primary, other) {
  const a = primary.row;
  const b = other.row;
  if (primary.kind === BILL_SOURCE.MEITUAN && primary.parts.length > 1) {
    return primary.parts.length === 2 && primary.parts.includes(MEITUAN_PAYMENT.BALANCE) &&
      a.transactionType === MEITUAN_TRANSACTION.REPAYMENT &&
      b.direction === DIRECTION.EXPENSE && MEITUAN_BANK_PARTY.test(b.counterparty) &&
      b.amountCents > 0 && b.amountCents < a.amountCents;
  }
  return a.amountCents - primary.fee === b.amountCents;
}

/** 同卡同日内先匹配到秒，再处理缺失时分秒或按日核对的美团余额混付。 */
function pairCardGroup({ left, right }, bank) {
  for (const exact of [true, false]) {
    pairUnique(left, right, (primary, other) => {
      const a = primary.row;
      const b = other.row;
      const mixedCard = bank && primary.kind === BILL_SOURCE.MEITUAN && primary.parts.length > 1;
      const timed = !mixedCard && a.time.length > DATE_LENGTH && b.time.length > DATE_LENGTH;
      if (timed !== exact || (timed && a.time !== b.time)) return false;
      if (bank ? !matchesCardAmount(primary, other) : a.amountCents !== b.amountCents) return false;
      if (!bank && primary.transfer && other.transfer && primary.transfer !== other.transfer) return false;
      const direction = bank && primary.transfer ? primary.transfer : a.direction;
      return direction === b.direction || direction === DIRECTION.NEUTRAL || b.direction === DIRECTION.NEUTRAL;
    }, (primary, other) => {
      const direction = bank && primary.transfer ? DIRECTION.INTERNAL :
        primary.row.direction === DIRECTION.NEUTRAL ? other.row.direction : primary.row.direction;
      primary.row = { ...primary.row, direction };
      if (!bank) {
        primary.transfer ||= other.transfer;
        primary.fee ||= other.fee;
      } else if (primary.fee) {
        primary.row.transferFeeCents = primary.fee;
      }
    });
  }
}

/** 仅对明确标有美团的渠道流水允许数秒入账差，不跨日期、不早于订单创建。 */
function matchesWalletTime(order, wallet) {
  if (order.time === wallet.time) return true;
  if (!/美团/.test(wallet.counterparty + wallet.description + wallet.category)) return false;
  if (order.createdTime && wallet.time < order.createdTime) return false;
  const lag = Date.parse(order.time.replace(' ', 'T') + 'Z') - Date.parse(wallet.time.replace(' ', 'T') + 'Z');
  return lag > 0 && lag <= MEITUAN_TIME_LAG_MS;
}

/** 渠道可能已带有银行来源。以美团原单为主，保留渠道金额和银行金额供追溯。 */
function matchMeituanWallets(entries) {
  const days = new Map();
  for (const entry of entries) {
    if (entry.absorbed || entry.kind === BILL_SOURCE.CMB) continue;
    const date = entry.row.time.slice(0, DATE_LENGTH);
    if (!days.has(date)) days.set(date, { orders: [], wallets: [] });
    const group = days.get(date);
    if (entry.kind === BILL_SOURCE.MEITUAN) {
      const channels = entry.parts.filter(part => part !== MEITUAN_PAYMENT.BALANCE);
      if (channels.length !== 1 || entry.parts.length > 2) continue;
      if (channels[0] === MEITUAN_PAYMENT.WECHAT) entry.channel = BILL_SOURCE.WECHAT;
      else if (channels[0] === MEITUAN_PAYMENT.ALIPAY) entry.channel = BILL_SOURCE.ALIPAY;
      else continue;
      entry.matched = false;
      group.orders.push(entry);
    } else {
      group.wallets.push(entry);
    }
  }
  for (const { orders, wallets } of days.values()) {
    pairUnique(orders, wallets, (order, wallet) => {
      if (wallet.transfer || !wallet.origins.some(origin => origin.kind === order.channel)) return false;
      const a = order.row;
      const b = wallet.row;
      if (a.direction !== b.direction && b.direction !== DIRECTION.NEUTRAL) return false;
      const amountMatches = order.parts.length === 2
        ? b.amountCents > 0 && b.amountCents < a.amountCents
        : b.amountCents === a.amountCents;
      return amountMatches && matchesWalletTime(a, b);
    });
  }
}

/** 还款可以同时有招行扣款和中行存入。按交易日匹配，保留钱包实付币种及所有原始来源。 */
function matchBoc(entries, statements) {
  const days = new Map();
  for (const entry of statements) {
    if (!days.has(entry.row.time)) days.set(entry.row.time, { payments: [], cards: [] });
    days.get(entry.row.time).cards.push(entry);
  }
  for (const entry of entries) {
    if (entry.absorbed || entry.kind === BILL_SOURCE.CMB) continue;
    if (isBocRepayment(entry)) entry.row = { ...entry.row, direction: DIRECTION.INTERNAL };
    const group = days.get(entry.row.time.slice(0, DATE_LENGTH));
    if (!group) continue;
    entry.matched = false;
    group.payments.push(entry);
  }
  for (const { payments, cards } of days.values()) {
    pairUnique(payments, cards, matchesBocTransaction, (payment, card) => {
      const direction = payment.row.direction === DIRECTION.NEUTRAL ? card.row.direction : payment.row.direction;
      payment.row = { ...payment.row, direction, currency: CURRENCY.CNY };
    });
  }
}

/** 支付宝与微信先按卡匹配，随后银行卡与各支付平台匹配，最后合并美团与代付渠道。 */
function matchSources(entries) {
  const active = entries.filter(({ kind, row }) => kind && kind !== BILL_SOURCE.BOC && (!row.currency || row.currency === CURRENCY.CNY) &&
    !INACTIVE_STATUS.test(row.status));
  for (const entry of active) {
    entry.transfer = transferDirection(entry);
    // 花呗还款在支付宝常标为不计收支，只能与银行扣款核对，不能吸收同额收入。
    if (isBocRepayment(entry) || (entry.kind === BILL_SOURCE.ALIPAY && accountingDirection(entry.row, entry.kind) === DIRECTION.INTERNAL)) {
      entry.transfer = DIRECTION.EXPENSE;
    }
    entry.fee = withdrawalFee(entry);
    entry.card = cardKey(entry.kind, entry.row);
    if (entry.kind === BILL_SOURCE.MEITUAN) entry.parts = paymentParts(entry.row);
  }
  for (const bank of [false, true]) {
    const groups = new Map();
    for (const entry of active) {
      const { row, kind, card } = entry;
      if (entry.absorbed || !card) continue;
      if (!bank && kind !== BILL_SOURCE.ALIPAY && kind !== BILL_SOURCE.WECHAT) continue;
      const key = JSON.stringify([row.time.slice(0, DATE_LENGTH), card]);
      if (!groups.has(key)) groups.set(key, { left: [], right: [] });
      const group = groups.get(key);
      entry.matched = false;
      if (kind === (bank ? BILL_SOURCE.CMB : BILL_SOURCE.WECHAT)) group.right.push(entry);
      else group.left.push(entry);
    }
    for (const group of groups.values()) {
      if (group.left.length && group.right.length) pairCardGroup(group, bank);
    }
  }
  matchBoc(active, entries.filter(entry => entry.kind === BILL_SOURCE.BOC));
  if (active.some(entry => entry.kind === BILL_SOURCE.MEITUAN)) matchMeituanWallets(active);
}

/**
 * 先合并同来源重叠文件，跨平台保留美团原单，否则按支付宝、微信、招行的优先级匹配。文件内相同记录按出现序号一一对应。
 * @param {Array} sources 已勾选文件，name 为文件名，kind 为 BILL_SOURCE，fileIndex 为导入序号，
 * rows 为原始明细。省略 kind 时沿用单一来源的原始行格式。
 * @returns {object} rows 为合并结果，duplicateCount 为减少的交易数。带来源的行中
 * origins 保存各个文件的 kind、name、fileIndex、原始 row，分类附带来源以隔离同名分类。
 */
export function mergeBills(sources) {
  const groups = new Map();
  const entries = [];
  let totalInputCount = 0;
  for (const [index, source] of sources.entries()) {
    const { name, kind, fileIndex = index + 1 } = source;
    const counts = new Map();
    totalInputCount += source.rows.length;
    for (const row of source.rows) {
      const key = getMergeKey(row, kind);
      const occurrence = counts.get(key) ?? 0;
      counts.set(key, occurrence + 1);
      if (!groups.has(key)) groups.set(key, []);
      const group = groups.get(key);
      if (!group[occurrence]) {
        const entry = { kind, row, origins: [], absorbed: false };
        group.push(entry);
        entries.push(entry);
      }
      // 同一平台的最新导入版本优先，但所有来源均可追溯。
      const entry = group[occurrence];
      entry.row = row;
      if (kind) entry.origins.push({ kind, name, fileIndex, row });
    }
  }
  matchSources(entries);
  const rows = [];
  for (const { row, kind, origins, absorbed } of entries) {
    if (absorbed) continue;
    rows.push(kind ? { ...row, direction: accountingDirection(row, kind), category: `${row.category} · ${kind}`, origins } : row);
  }
  return { rows, duplicateCount: totalInputCount - rows.length };
}
