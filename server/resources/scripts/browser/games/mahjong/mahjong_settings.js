import {
  createMahjongRules, getMahjongVariantDisplay, getMahjongVariants, MAHJONG_DEFAULT_VARIANT, MAHJONG_FAN_NAMES,
  MahjongKongDiscardPolicy, MahjongKongPayer, MahjongScoreMode, MahjongSpecialMeld, MahjongWinPolicy,
} from "../../../common/games/mahjong/index.js";

const BASIC_FIELDS = {
  includeHonors: "使用字牌", includeFlowers: "使用花牌", useWildTile: "启用宝牌",
  allowChi: "允许吃牌", allowReady: "允许报听",
};
const OPENING_FIELDS = {
  exchangeThree: "开局换三张", requireMissingSuit: "定缺", continueAfterWin: "血战到底",
};
const EXTRA_FIELDS = {
  showConcealedKong: "公开暗杠", allowRobKong: "允许抢杠胡",
  reserveTiles: "预留牌数", winPolicy: "多人胡牌裁决", firstWinnerDeals: "首胡坐庄",
  passWinRestriction: "过胡后须加番才能再胡", kongAfterDrawOnly: "摸牌后才能暗杠或补杠",
  allowDelayedAddedKong: "允许延后补杠",
  kongDrawFromFront: "杠后从牌墙前端补牌", kongDiscardPolicy: "杠上炮的杠分",
};
const EXHAUSTION_FIELDS = {
  checkReady: "查大叫", refundUnreadyKongs: "未听退杠", flowerPigPenalty: "花猪每家赔分（0 关闭）",
};
const WIN_SCORE_FIELDS = {
  doublePerFan: "每番翻倍", fanLimit: "封顶番数（0 不封顶）", dealerBonus: "庄家加倍", repeatBonus: "每连庄再加一倍",
  closedPayerDouble: "未开门的输家翻倍", paymentLimit: "单家胡分上限（0 不封顶）",
  baseScoreMultiplier: "基础分", selfDrawBonus: "自摸额外加底",
  discardSourceLossMultiplier: "点炮胡的点炮者输分倍数",
  discardOtherLossMultiplier: "点炮胡非点炮输分倍数",
  selfDrawLossMultiplier: "自摸胡输分倍数",
};
const HAND_FIELDS = {
  requireOpen: "吃碰明杠开门后才能胡", requireAllSuits: "万条筒三门齐",
  requireTerminalOrHonor: "须有幺九或字牌", requirePung: "须有一刻或杠",
};
const RIICHI_FIELDS = { allowReady: "允许立直", openTanyao: "允许副露断幺九", liability: "役满责任支付" };
const MOUTH_FIELDS = { requireOpen: "胡牌须开口", require258Pair: "小胡二五八作将", perMeldFan: "口口翻", liability: "启用承包" };
const SPECIAL_FIELDS = {
  dragonPairAsPung: "中发白对子可代刻", windKong: "旋风杠（东南西北）", dragonKong: "喜杠（中发白）",
  selfDrawEnd: "末尾分张数（0 关闭）",
};
const KONG_LABELS = {
  exposedKong: "明杠", concealedKong: "暗杠", addedKong: "补杠", [MahjongSpecialMeld.HonorBank]: "亮字杠",
  [MahjongSpecialMeld.WindKong]: "旋风杠", [MahjongSpecialMeld.DragonKong]: "喜杠",
};
/** 固定计分方式给出规则速查。通用番表仍逐项可调。 */
const SCORING_GUIDES = {
  [MahjongScoreMode.Riichi]: {
    title: "役种与点数",
    items: [
      ["和牌条件", "至少一役。宝牌、杠宝牌和里宝牌各加一番，不能单独成役。无赤五。"],
      ["立直与振听", "门前听牌可立直，宣言成立时交 1,000 点。自己打过任一听牌即振听，只能自摸。见逃至下次摸牌或副露，立直后持续到局末。"],
      ["常见一番役", "立直、一发、门前清自摸和、平和、断幺九、一杯口、役牌、抢杠、岭上开花、海底摸月、河底捞鱼。"],
      ["二番以上", "两立直、七对子、对对和、三暗刻等。三色同顺、一气通贯、混全带幺九、混一色、清一色等副露减一番。"],
      ["满贯及以上", "4 番 30 符、3 番 60 符切上满贯。6 番跳满，8 番倍满，11 番三倍满，13 番四倍满。役满可以复合。"],
      ["流局与本场", "形式听牌有效，未听方合付 3,000 点。庄家听牌或和牌连庄，每本场增加 300 点。流局时立直棒留在桌上。"],
    ],
  },
  [MahjongScoreMode.Mouth]: {
    title: "开口翻计分",
    items: [
      ["小胡", "底分 1。庄家参与时翻倍，自摸三家翻倍，放冲只翻放冲方。"],
      ["大胡", "每项底分 10，可叠加。碰碰胡、清一色、将一色、风一色、全求人、抢杠、杠上花、海底捞。自摸或放冲按 1.5 倍，不分庄闲。"],
      ["软硬胡", "赖子当本身或无赖子是硬胡，翻倍。赖子替代别的牌为软胡。红中和赖子单杠不算开口。"],
      ["逐家计价", "三家各按自己的倍数与赢家倍数相乘。开口、明杠和单张杠各翻倍，暗杠四倍。口口翻按每口累加。"],
      ["承包", "启用后，抢杠由被抢者包付，清一色由第三次开口的供牌者包付，全求人由未听牌的放冲者包付。先逐家封顶再合计。"],
    ],
  },
};
const HONOR_BANK_HEADING_ID = "mj-honor-bank-title";
const POLICY_LABELS = {
  [MahjongWinPolicy.Multiple]: "一炮多响", [MahjongWinPolicy.Nearest]: "座次优先", [MahjongWinPolicy.HighestFan]: "最高番优先",
};
const PAYER_LABELS = { [MahjongKongPayer.All]: "其余各家", [MahjongKongPayer.Source]: "供牌者" };
const POLICY_OPTIONS = {
  winPolicy: POLICY_LABELS,
  kongDiscardPolicy: {
    [MahjongKongDiscardPolicy.Keep]: "保留杠分", [MahjongKongDiscardPolicy.Refund]: "退回本杠",
    [MahjongKongDiscardPolicy.Transfer]: "呼叫转移",
  },
};
const NUMERIC_LIMITS = {
  reserveTiles: [0, 16, 1], dealerRounds: [1, null, 1], fanLimit: [0, 30, 1],
  selfDrawEnd: [0, 4, 1], maxWildForSmallWin: [0, 4, 1], initialPoints: [0, null, 100],
};
const byId = id => document.getElementById(id);

/** 使用统一配置中的玩法名称，旧回放回退为玩法 ID。 */
export function variantLabel(id) {
  return getMahjongVariantDisplay(id).name;
}

/** 根据统一配置建立玩法和可选规则，管理联机房间生效的只读规则。 */
export class MahjongSettings {
  variant = getMahjongVariants()[1] ?? MAHJONG_DEFAULT_VARIANT;
  #fields = [];
  #baseRules;
  #local = null;
  #change;

  /** @param {() => void} onChange 通知牌桌预览新的玩法名称。 */
  constructor(onChange) {
    this.#change = onChange;
    byId("mj-variant-names").textContent = getMahjongVariants().map(variantLabel).join(" / ");
    const choices = getMahjongVariants().map(id => {
      const display = getMahjongVariantDisplay(id);
      const label = document.createElement("label");
      label.className = "mj-variant";
      label.title = display.description;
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
      title.textContent = display.name;
      words.append(title);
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
    this.#baseRules = rules;
    this.#fields = [];
    byId("mj-variant-detail").textContent = getMahjongVariantDisplay(variant).description;
    for (const input of byId("mj-variants").querySelectorAll("input")) input.checked = input.value === variant;
    const fields = labels => Object.entries(labels).map(([key, label]) =>
      this.#field([key], label, rules[key], POLICY_OPTIONS[key]));
    const heading = text => {
      const title = document.createElement("h3");
      title.textContent = text;
      return title;
    };
    const riichi = rules.scoreMode === MahjongScoreMode.Riichi;
    const mouth = rules.scoreMode === MahjongScoreMode.Mouth;
    const guide = SCORING_GUIDES[rules.scoreMode];
    const hasOpening = Object.keys(OPENING_FIELDS).some(key => rules[key]);
    const regional = !guide && (rules.windKong || rules.dragonKong || rules.requireAllSuits || rules.requirePung);
    const primary = riichi ? RIICHI_FIELDS : mouth ? MOUTH_FIELDS : regional ? HAND_FIELDS
      : hasOpening ? OPENING_FIELDS : BASIC_FIELDS;
    byId("mj-rule-fields").replaceChildren(...fields(primary), ...fields({ dealerRounds: riichi ? "场风圈数" : "坐庄圈数" }));
    const note = text => {
      const p = document.createElement("p");
      p.className = "mj-note";
      p.textContent = text;
      return p;
    };
    const advanced = [heading("开局与行牌")];
    if (riichi) {
      advanced.push(...fields({ initialPoints: "每家起始点数", allowChi: "允许吃牌", allowRobKong: "允许抢加杠" }),
        note("四人无赤五，固定 14 张王牌。按座次取最近一家荣和。默认东南两场，庄家听牌连庄。"));
    } else if (mouth) {
      advanced.push(...fields({
        allowChi: "允许吃牌", allowRobKong: "允许抢杠", allowDelayedAddedKong: "允许延后补杠",
        redCenterKong: "红中单张杠", wildKong: "赖子单张杠",
        blockWildCalls: "赖子禁吃碰杠与接炮",
        reserveTiles: "预留牌数", selfDrawEnd: "末尾分张数", maxWildForSmallWin: "小胡最多几张赖子",
        allowLooseJiang: "允许乱将一色", allowLooseHonors: "允许乱风一色", winPolicy: "多人胡牌裁决",
      }), heading("开口翻计分"), ...fields({
        dealerBonus: "小胡庄家翻倍", baseScoreMultiplier: "基础分", paymentLimit: "单家封顶（0 不封顶）",
      }));
    } else {
      if (primary !== BASIC_FIELDS) advanced.push(...fields(BASIC_FIELDS));
      if (primary !== OPENING_FIELDS) advanced.push(...fields(OPENING_FIELDS));
      advanced.push(...fields(EXTRA_FIELDS), heading("成牌条件与特殊杠"));
      if (!regional) advanced.push(...fields(HAND_FIELDS));
      advanced.push(...fields(SPECIAL_FIELDS), heading("牌墙摸完后"), ...fields(EXHAUSTION_FIELDS),
        heading("胡牌计分"), ...fields(WIN_SCORE_FIELDS),
        note("每番翻倍时平胡为 1 底。线性计分时按含底番的总番数计底。自摸先加底，再乘基础分和输分倍数。"));
    }
    for (const [kind, value] of Object.entries(rules.kongPayments)) {
      if (guide) break;
      const heading = document.createElement("h3");
      heading.textContent = KONG_LABELS[kind];
      const payments = [this.#field(["kongPayments", kind, "amount"], "每家杠分", value.amount),
        this.#field(["kongPayments", kind, "payer"], "承担者", value.payer, PAYER_LABELS),
        this.#field(["kongPayments", kind, "dealerDouble"], "庄家翻倍", value.dealerDouble)];
      if (kind === MahjongSpecialMeld.HonorBank) advanced.push(...this.#honorBank(heading, payments, rules.datongHonors));
      else advanced.push(heading, ...payments);
    }
    byId("mj-advanced-rules").replaceChildren(...advanced);
    for (const id of ["mj-fan-button", "mj-fans-title"]) byId(id).textContent = guide?.title ?? "番型设置";
    byId("mj-fan-rules").classList.toggle("mj-fan-grid", !guide);
    byId("mj-fan-rules").replaceChildren(...(guide ? guide.items.flatMap(([label, text]) => [heading(label), note(text)])
      : Object.entries(rules.fan).map(([key, value]) => this.#field(["fan", key], MAHJONG_FAN_NAMES[key], value))));
    const summary = byId("mj-rule-summary");
    const updateSummary = () => {
      const enabled = key => this.#fields.find(field => field.path[0] === key)?.input.checked ?? rules[key];
      const notes = [];
      if (riichi) notes.push("至少一役才能和牌，宝牌只加番", "Bot 会评估役种、进张和对手立直后的安全牌");
      if (mouth) notes.push("翻牌顺推一位作赖子", "Bot 会权衡开口、留将与单张杠");
      if (regional) notes.push("夹胡含边胡和单钓，单飘比双飘多一番", "Bot 会优先保留满足胡牌条件的搭子");
      if (enabled("exchangeThree")) notes.push("同门三张，随机方向交换");
      if (enabled("requireMissingSuit")) notes.push("先打完缺门才能胡");
      if (enabled("continueAfterWin")) notes.push("三家胡牌或摸完即结算");
      summary.hidden = !notes.length;
      summary.textContent = notes.length ? notes.join("。") + "。" : "";
    };
    for (const { path, input } of this.#fields) {
      if (Object.hasOwn(OPENING_FIELDS, path[0])) input.addEventListener("change", updateSummary);
    }
    updateSummary();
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
    // 各计分方式只显示相关的选项，保留其余预设字段与房间规则覆盖。
    const rules = structuredClone(this.#baseRules);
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
