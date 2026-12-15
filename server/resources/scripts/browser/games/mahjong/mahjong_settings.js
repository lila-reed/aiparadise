import {
  createMahjongRules, getMahjongVariantDisplay, getMahjongVariants, MAHJONG_DEFAULT_VARIANT, MAHJONG_FAN_NAMES,
  MahjongKongPayer, MahjongSpecialMeld, MahjongWinPolicy,
} from "../../../common/games/mahjong/index.js";

const BASIC_FIELDS = {
  includeHonors: "使用字牌", includeFlowers: "使用花牌", useWildTile: "启用宝牌",
  allowChi: "允许吃牌", allowReady: "允许报听", dealerRounds: "坐庄圈数",
};
const EXTRA_FIELDS = {
  showConcealedKong: "公开暗杠", allowRobKong: "允许抢杠胡",
  reserveTiles: "预留牌数", winPolicy: "多人胡牌裁决",
};
const WIN_SCORE_FIELDS = {
  baseScoreMultiplier: "每番基础分",
  discardSourceLossMultiplier: "点炮胡的点炮者输分倍数",
  discardOtherLossMultiplier: "点炮胡非点炮输分倍数",
  selfDrawLossMultiplier: "自摸胡输分倍数",
};
const KONG_LABELS = { exposedKong: "明杠", concealedKong: "暗杠", addedKong: "补杠", [MahjongSpecialMeld.HonorBank]: "亮字杠" };
const HONOR_BANK_HEADING_ID = "mj-honor-bank-title";
const POLICY_LABELS = {
  [MahjongWinPolicy.Multiple]: "一炮多响", [MahjongWinPolicy.Nearest]: "座次优先", [MahjongWinPolicy.HighestFan]: "最高番优先",
};
const PAYER_LABELS = { [MahjongKongPayer.All]: "其余各家", [MahjongKongPayer.Source]: "供牌者" };
const NUMERIC_LIMITS = { reserveTiles: [6, 16, 1], dealerRounds: [1, null, 1] };
const byId = id => document.getElementById(id);

/** 使用统一配置中的玩法名称，旧回放回退为玩法 ID。 */
export function variantLabel(id) {
  return getMahjongVariantDisplay(id).name;
}

/** 根据统一配置建立玩法和可选规则，管理联机房间生效的只读规则。 */
export class MahjongSettings {
  variant = getMahjongVariants()[1] ?? MAHJONG_DEFAULT_VARIANT;
  #fields = [];
  #local = null;
  #change;

  /** @param {() => void} onChange 通知牌桌预览新的玩法名称。 */
  constructor(onChange) {
    this.#change = onChange;
    const choices = getMahjongVariants().map(id => {
      const display = getMahjongVariantDisplay(id);
      const label = document.createElement("label");
      label.className = "mj-variant";
      const input = document.createElement("input");
      input.type = "radio";
      input.name = "mj-variant";
      input.value = id;
      input.addEventListener("change", () => {
        if (input.checked) this.apply(id);
      });
      const icon = document.createElement("span");
      icon.className = "mj-variant-mark";
      icon.textContent = display.icon;
      icon.setAttribute("aria-hidden", "true");
      const words = document.createElement("span");
      const title = document.createElement("strong");
      const detail = document.createElement("small");
      title.textContent = display.name;
      detail.textContent = display.description;
      detail.hidden = !display.description;
      words.append(title, detail);
      label.append(input, icon, words);
      return label;
    });
    byId("mj-variants").append(...choices);
    for (const button of document.querySelectorAll("[data-rule-dialog]")) {
      const dialog = byId(button.getAttribute("aria-controls"));
      button.addEventListener("click", () => dialog.showModal());
      dialog.addEventListener("close", () => {
        const settings = byId("mj-settings");
        if (settings.hasAttribute("popover") && !document.querySelector(":popover-open, dialog[open]")) {
          settings.showPopover();
          button.focus({ preventScroll: true });
        }
      });
    }
    this.apply(this.variant, {}, false);
  }

  /** 切换玩法或展示房间设置。 */
  apply(variant, overrides = {}, notify = true) {
    const rules = createMahjongRules(variant, overrides);
    this.variant = variant;
    this.#fields = [];
    for (const input of byId("mj-variants").querySelectorAll("input")) input.checked = input.value === variant;
    byId("mj-rule-fields").replaceChildren(...Object.entries(BASIC_FIELDS).map(([key, label]) =>
      this.#field([key], label, rules[key])));
    const advanced = Object.entries(EXTRA_FIELDS).map(([key, label]) => this.#field([key], label, rules[key],
      key === "winPolicy" ? POLICY_LABELS : null));
    const winScoreHeading = document.createElement("h3");
    winScoreHeading.textContent = "胡牌计分";
    const winScoreNote = document.createElement("small");
    winScoreNote.className = "mj-note";
    winScoreNote.textContent = "每家输分为番数乘以每番基础分和对应倍数。赢家或输家是庄家时，首局额外乘 2，此后每连庄一局，倍数加 1。";
    advanced.push(winScoreHeading, ...Object.entries(WIN_SCORE_FIELDS).map(([key, label]) =>
      this.#field([key], label, rules[key])), winScoreNote);
    for (const [kind, value] of Object.entries(rules.kongPayments)) {
      const heading = document.createElement("h3");
      heading.textContent = KONG_LABELS[kind];
      const payments = [this.#field(["kongPayments", kind, "amount"], "每家杠分", value.amount),
        this.#field(["kongPayments", kind, "payer"], "承担者", value.payer, PAYER_LABELS),
        this.#field(["kongPayments", kind, "dealerDouble"], "庄家翻倍", value.dealerDouble)];
      if (kind === MahjongSpecialMeld.HonorBank) advanced.push(...this.#honorBank(heading, payments, rules.datongHonors));
      else advanced.push(heading, ...payments);
    }
    byId("mj-advanced-rules").replaceChildren(...advanced);
    byId("mj-fan-rules").replaceChildren(...Object.entries(rules.fan).map(([key, value]) =>
      this.#field(["fan", key], MAHJONG_FAN_NAMES[key], value)));
    if (notify) this.#change();
  }

  /** 保留加入房间前的草稿，离开后恢复。 */
  lock(room) {
    if (!this.#local) {
      let rules;
      try {
        rules = this.read();
      } catch {
        rules = createMahjongRules(this.variant);
      }
      this.#local = { variant: this.variant, rules };
    }
    this.apply(room.variant, room.rules, false);
    byId("mj-settings-fields").disabled = true;
    for (const dialog of document.querySelectorAll(".mj-rule-dialog[open]")) dialog.close();
  }

  /** 还原当前玩家的单机设置。 */
  unlock() {
    if (!this.#local) return;
    const { variant, rules } = this.#local;
    this.#local = null;
    this.apply(variant, rules, false);
    byId("mj-settings-fields").disabled = false;
  }

  /** 收集全部可选字段并交给引擎校验。 */
  read() {
    const rules = {};
    for (const { path, input } of this.#fields) {
      let group = rules;
      for (const key of path.slice(0, -1)) group = group[key] ??= {};
      group[path.at(-1)] = input.type === "checkbox" ? input.checked
        : input.type === "number" ? input.valueAsNumber : input.value;
    }
    return createMahjongRules(this.variant, rules);
  }

  /** 将启用开关放在亮字杠标题旁，只禁用对应的计分控件。 */
  #honorBank(heading, payments, enabled) {
    heading.id = HONOR_BANK_HEADING_ID;
    const header = document.createElement("div");
    header.className = "mj-honor-bank-heading";
    const toggle = this.#field(["datongHonors"], "启用亮字杠", enabled);
    const checkbox = toggle.querySelector("input");
    header.append(heading, toggle);
    const group = document.createElement("fieldset");
    group.className = "mj-honor-bank-payments";
    group.setAttribute("aria-labelledby", heading.id);
    group.append(...payments);
    group.disabled = !enabled;
    checkbox.addEventListener("change", () => { group.disabled = !checkbox.checked; });
    return [header, group];
  }

  /** 为一个规则字段生成与其值类型相符的原生控件。 */
  #field(path, label, value, options = null) {
    const row = document.createElement("label");
    row.className = "mj-field";
    const name = document.createElement("span");
    name.textContent = label;
    let input;
    if (options) {
      input = document.createElement("select");
      input.append(...Object.entries(options).map(([key, title]) => new Option(title, key)));
      input.value = value;
    } else {
      input = document.createElement("input");
      if (typeof value === "boolean") {
        input.type = "checkbox";
        input.checked = value;
      } else {
        input.type = "number";
        const [min, max, step] = NUMERIC_LIMITS[path[0]] ?? [0, null, "any"];
        input.min = min;
        if (max !== null) input.max = max;
        input.step = step;
        input.value = value;
        input.required = true;
      }
    }
    row.append(name, input);
    this.#fields.push({ path, input });
    return row;
  }
}
