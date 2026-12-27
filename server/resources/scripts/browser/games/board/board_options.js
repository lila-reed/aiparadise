import { getBoardOptions, getBoardVariant } from "../../../common/games/board/board_rules.js";
import { byId } from "../game_dom.js";

/** 单机与联机使用相同的桌规表单和默认值。 */
export class BoardOptions {
  #fields;
  #variant;
  constructor(form) {
    const fields = this.#fields = form.querySelector(".table-fields");
    fields.append(byId("table-fields").content.cloneNode(true));
    const choice = fields.querySelector("[name=playerCount]");
    for (let n = 2; n <= getBoardVariant("halma").maxPlayers; n++) choice.add(new Option(n + " 人", n));
  }

  /** 隐藏无关选项并还原当前棋种的选择。 */
  show(variant, options = {}) {
    this.#variant = variant;
    const current = getBoardOptions(variant, options);
    const fields = this.#fields;
    fields.hidden = variant !== "gomoku" && variant !== "halma";
    fields.querySelector(".renju-fields").hidden = variant !== "gomoku";
    fields.querySelector(".star-fields").hidden = variant !== "halma";
    fields.querySelector("[name=forbidden]").value = current.forbidden ? "yes" : "no";
    fields.querySelector("[name=warnThree]").checked = current.warnThree;
    fields.querySelector("[name=warnFour]").checked = current.warnFour;
    fields.querySelector("[name=playerCount]").value = current.playerCount;
  }

  read() {
    const fields = this.#fields;
    return getBoardOptions(this.#variant, {
      playerCount: Number(fields.querySelector("[name=playerCount]").value),
      forbidden: fields.querySelector("[name=forbidden]").value === "yes",
      warnThree: fields.querySelector("[name=warnThree]").checked,
      warnFour: fields.querySelector("[name=warnFour]").checked,
    });
  }
}

/** 贯穿棋桌、房间列表和回放的简要桌规说明。 */
export function tableSummary(variant, options) {
  if (variant === "halma") return options.playerCount + " 人跳棋";
  if (variant !== "gomoku") return "";
  const alerts = [options.warnThree && "三", options.warnFour && "四"].filter(Boolean).join("、");
  return (options.forbidden ? "有禁手" : "无禁手") + " · " + (alerts ? alerts + "连提醒" : "无提醒");
}
