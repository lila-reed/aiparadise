"use strict";

/**
 * 提供可由种子复现的整数随机数序列。
 */
export class SeededRandom {
  constructor(seed) {
    this._state = seed >>> 0;
  }

  next() {
    this._state = (this._state + 0x6D2B79F5) >>> 0;
    let value = this._state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  }

  nextInteger(minimum, maximumExclusive) {
    return minimum + Math.floor(this.next() * (maximumExclusive - minimum));
  }
}
