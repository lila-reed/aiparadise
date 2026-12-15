import { BILL_SOURCE, CURRENCY, DIRECTION, MEITUAN_PAYMENT, MEITUAN_TRANSACTION } from './bill_sources.js';

const BOC_NAME = /中国银行|中行/;
const CREDIT_TAIL = /(?:中国银行|中行)(?:信用卡|贷记卡)?\s*[（(]?\s*(?:尾号)?\s*(\d{4})(?!\d)/g;
const TAIL_ONLY = /(?:尾号\s*|[（(])(\d{4})(?!\d)/g;
const MONEY = '(\\d+(?:,\\d{3})*(?:\\.\\d{1,2})?)';
const CURRENCY_MARKS = {
  [CURRENCY.USD]: '(?:USD|US\\$|美元|美金|\\$)',
  [CURRENCY.CNY]: '(?:CNY|RMB|人民币|￥|¥)',
};

/** 支付宝还信用卡时，付款银行卡与还款目标可能不同。 */
export function isBocRepayment({ kind, row }) {
  if (kind !== BILL_SOURCE.ALIPAY || row.direction === DIRECTION.INCOME) return false;
  const target = [row.description, row.counterparty, row.category].join(' ');
  const namedCard = /(?:中国银行|中行)(?:信用卡|贷记卡)/.test(row.paymentMethod);
  return (BOC_NAME.test(target) || (namedCard && !/银行/.test(target))) &&
    /信用卡/.test(target) && /还款/.test(target + ' ' + row.status);
}

/** 取还款目标尾号。仅账单明确写明中行但未提供尾号时允许同币同额唯一匹配。 */
function matchesRepaymentCard(row, card) {
  const target = [row.counterparty, row.description, row.note].join(' ');
  const tails = [...target.matchAll(CREDIT_TAIL), ...target.matchAll(TAIL_ONLY),
    ...(row.paymentMethod || '').matchAll(CREDIT_TAIL)].map(match => match[1]);
  if (!tails.length) return card.currency === CURRENCY.CNY && BOC_NAME.test(target);
  return tails.every(tail => tail === card.accountLast4);
}

/** 只使用单据明确列出的另一币种金额，不按当前汇率推算历史账单。 */
function confirmsAmount(row, currency, amountCents) {
  const text = [row.description, row.note, row.paymentMethod].join(' ');
  const mark = CURRENCY_MARKS[currency];
  const pattern = new RegExp(mark + '\\s*[:：]?\\s*' + MONEY + '(?![\\d.])|(?<![\\d.])' + MONEY + '\\s*' + mark, 'gi');
  const amounts = [...text.matchAll(pattern)].map(match => {
    const [whole, fraction = ''] = (match[1] || match[2]).replaceAll(',', '').split('.');
    return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  });
  return amounts.length ? amounts.every(amount => amount === amountCents) : undefined;
}

/** 普通刷卡要求同日同卡同方向，信用卡还款对应中行存入。跨币种还须有原币或结算金额凭据。 */
export function matchesBocTransaction(payment, statement) {
  const row = payment.row;
  const card = statement.row;
  if (!card.accountLast4) return false;
  const repayment = isBocRepayment(payment);
  if (repayment) {
    if (card.direction !== DIRECTION.INTERNAL || !matchesRepaymentCard(row, card)) return false;
  } else {
    if (payment.transfer || card.direction === DIRECTION.INTERNAL) return false;
    if (payment.card !== '中国银行' + card.accountLast4 || /储蓄卡|借记卡/.test(row.paymentMethod)) return false;
    if (row.direction !== card.direction && row.direction !== DIRECTION.NEUTRAL) return false;
    if (payment.kind === BILL_SOURCE.MEITUAN && payment.parts.length > 1) {
      return card.currency === CURRENCY.CNY && payment.parts.length === 2 && payment.parts.includes(MEITUAN_PAYMENT.BALANCE) &&
        row.transactionType === MEITUAN_TRANSACTION.REPAYMENT && card.direction === DIRECTION.EXPENSE &&
        /^(?:[（(]特约[）)])?美团$/.test(card.counterparty) && card.amountCents < row.amountCents;
    }
  }
  if (card.currency === CURRENCY.CNY) return row.amountCents === card.amountCents;
  if (card.currency !== CURRENCY.USD) return false;
  const original = confirmsAmount(row, CURRENCY.USD, card.amountCents);
  const settled = confirmsAmount(card, CURRENCY.CNY, row.amountCents);
  return original !== false && settled !== false && (original === true || settled === true);
}
