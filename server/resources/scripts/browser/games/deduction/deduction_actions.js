import { DEDUCTION_SPEAK, DeductionSpeechChannel } from "../../../common/games/deduction/index.js";
import { AvalonDecisionType } from "../../../common/games/deduction/avalon/index.js";
import { WerewolfDecisionType, WerewolfPotion } from "../../../common/games/deduction/werewolf/index.js";
import { REQUEST_LABEL } from "./deduction_page_config.js";
import { button, element } from "./deduction_dom.js";

/** 跳过当前动作时显示的规则用词。 */
const PASS_LABEL = {
  [WerewolfDecisionType.Guard]: "空守", [WerewolfDecisionType.Hunt]: "放弃开枪", [WerewolfDecisionType.Witch]: "不用药",
};

/** 通过发言表单提交文本或主动跳过。 */
function speechForm(request, submit) {
  const form = element("form", "speech-form");
  const input = element("textarea", "speech-input");
  const label = element("label", "speech-label", request.channel === DeductionSpeechChannel.Private ? "私聊发言" : "公开发言");
  input.id = "speech-text";
  input.rows = 2;
  input.required = true;
  input.placeholder = "输入发言内容…";
  label.htmlFor = input.id;
  const controls = element("div", "action-buttons");
  const send = element("button", "button button-primary", "发送发言");
  send.type = "submit";
  controls.append(send, button("跳过发言", () => submit(null)));
  form.append(label, input, controls);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    submit(input.value.trim());
  });
  return form;
}

/** 构建带人数限制的阿瓦隆组队选择器。 */
function teamForm(request, seatLabel, submit) {
  const form = element("form", "team-form");
  const selected = new Set();
  const choices = element("div", "target-grid");
  const counter = element("span", "muted");
  counter.setAttribute("aria-live", "polite");
  const confirm = element("button", "button button-primary", "确认队伍");
  confirm.type = "submit";
  const options = request.targetIds.map((id) => {
    const label = element("label", "target-option");
    const input = document.createElement("input");
    input.type = "checkbox";
    input.addEventListener("change", () => {
      if (input.checked) selected.add(id);
      else selected.delete(id);
      updateCount();
    });
    label.append(input, seatLabel(id));
    choices.append(label);
    return input;
  });

  /** 同步组队按钮、选择计数及剩余席位。 */
  function updateCount() {
    const complete = selected.size === request.teamSize;
    for (const input of options) input.disabled = complete && !input.checked;
    confirm.disabled = !complete;
    counter.textContent = `已选 ${selected.size} / ${request.teamSize} 人`;
  }

  const controls = element("div", "action-buttons");
  controls.append(confirm, counter);
  form.append(choices, controls);
  updateCount();
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    submit([...selected]);
  });
  return form;
}

/** 根据公开表决或私有任务票的合法选项生成按钮。 */
function voteButtons(request, submit) {
  const teamVote = request.type === AvalonDecisionType.TeamVote;
  const labels = teamVote ? ["否决队伍", "同意队伍"] : ["任务失败", "任务成功"];
  const controls = element("div", "action-buttons");
  for (const choice of request.choices) {
    controls.append(button(labels[Number(choice)], () => submit(choice), choice ? "button button-primary" : "button"));
  }
  return controls;
}

/** 显示女巫这次可以看到的袭击目标和用药选项。 */
function potionControls(request, seatLabel, submit) {
  const controls = element("div", "potion-controls");
  if (request.wolfVictimId !== null) {
    controls.append(element("p", "muted", `狼人袭击目标为 ${seatLabel(request.wolfVictimId)}。`));
  }
  const options = element("div", "action-buttons");
  if (request.saveTargetId !== null) {
    options.append(button(`救下 ${seatLabel(request.saveTargetId)}`, () => submit({ potion: WerewolfPotion.Save }), "button button-primary"));
  }
  options.append(button(PASS_LABEL[request.type], () => submit(null)));
  controls.append(options);
  if (request.poisonTargetIds.length > 0) {
    const targets = element("div", "action-buttons");
    for (const id of request.poisonTargetIds) {
      targets.append(button(`毒杀 ${seatLabel(id)}`, () => submit({ potion: WerewolfPotion.Poison, targetId: id })));
    }
    controls.append(targets);
  }
  return controls;
}

/** 为夜间、放逐和刺杀等单目标请求生成合法选项。 */
function targetButtons(request, seatLabel, submit) {
  const controls = element("div", "action-buttons");
  for (const id of request.targetIds) {
    controls.append(button(seatLabel(id), () => submit(id)));
  }
  if (request.canPass) controls.append(button(PASS_LABEL[request.type] ?? "弃票", () => submit(null), "button button-quiet"));
  return controls;
}

/** 只为当前视角实际获得的请求渲染相应的决策控件。 */
export function renderDecision(request, seatLabel, onDecision) {
  const submit = (value) => onDecision({ type: request.type, value }, request.id);
  if (request.type === DEDUCTION_SPEAK) return speechForm(request, submit);
  const content = element("div", "decision-content");
  content.append(element("p", "decision-prompt", REQUEST_LABEL[request.type]));
  switch (request.type) {
    case AvalonDecisionType.ProposeTeam: content.append(teamForm(request, seatLabel, submit)); break;
    case AvalonDecisionType.TeamVote:
    case AvalonDecisionType.QuestVote: content.append(voteButtons(request, submit)); break;
    case WerewolfDecisionType.Witch: content.append(potionControls(request, seatLabel, submit)); break;
    default: content.append(targetButtons(request, seatLabel, submit));
  }
  return content;
}
