/** 文件类型同时用作分类和来源标签。 */
export const BILL_SOURCE = Object.freeze({
  /** 支付宝交易明细 CSV。 */
  ALIPAY: '支付宝',
  /** 微信支付交易明细 XLSX。 */
  WECHAT: '微信',
  /** 美团钱包交易账单 CSV。 */
  MEITUAN: '美团',
  /** 招商银行交易流水 PDF。 */
  CMB: '招商银行',
  /** 中国银行信用卡月结单 PDF。 */
  BOC: '中国银行信用卡',
});

/** 账单中保留的结算币种代码。 */
export const CURRENCY = Object.freeze({
  /** 人民币。 */
  CNY: 'CNY',
  /** 美元。 */
  USD: 'USD',
});

/** 图表和汇总使用的时间粒度。 */
export const PERIOD = Object.freeze({
  /** 按日汇总。 */
  DAY: 'day',
  /** 按月汇总。 */
  MONTH: 'month',
});

/** 美团账单记录的交易类型。 */
export const MEITUAN_TRANSACTION = Object.freeze({
  /** 普通支付。 */
  PAYMENT: '支付',
  /** 还款。 */
  REPAYMENT: '还款',
  /** 退款。 */
  REFUND: '退款',
});

/** 合并后的收支方向，内部转账和中性流水均保留原分类。 */
export const DIRECTION = Object.freeze({
  /** 实际收入。 */
  INCOME: '收入',
  /** 购入商品或服务等支出。 */
  EXPENSE: '支出',
  /** 不参与结余计算的流水。 */
  NEUTRAL: '不计收支',
  /** 内部账户之间的资金转移。 */
  INTERNAL: '内部转账',
});

/** 支付宝、美团原始收支标记，内部转账在归并后另行判断。 */
export const CSV_DIRECTIONS = Object.freeze([DIRECTION.INCOME, DIRECTION.EXPENSE, DIRECTION.NEUTRAL]);

/** 缺失分类的统一显示名。 */
export const UNCATEGORIZED = '未分类';

/** 银行账单的标题既用于拖放识别，也用于解析校验。 */
export const BANK_TITLE = Object.freeze({
  CMB: '招商银行交易流水',
  BOC: '中国银行信用卡账单',
});

/** 银行流水的默认状态。 */
export const POSTED_STATUS = '已记账';

/** 美团混合支付时用于识别实际扣款渠道的名称。 */
export const MEITUAN_PAYMENT = Object.freeze({
  BALANCE: '美团余额',
  WECHAT: '微信支付',
  ALIPAY: '支付宝支付',
});
