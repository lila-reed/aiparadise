import { INTERACTION_SPEAK } from "../../../common/games/interaction/interaction_rules.js";
import { HedbanzDecisionType } from "../../../common/games/interaction/hedbanz/index.js";
import { button, byId, element } from "./interaction_dom.js";

/** 从当前座位的公开记录还原时间线，单独标记点评与赛后感言。 */
export function historyRows(state, name, clips) {
  if (!state) return [];
  const rows = [];
  const social = state.socialHistory ?? [];
  const socialIds = new Set(social.map(item => item.requestId));
  const byRequest = new Map();
  const regular = new Map();
  const key = (player, type, round, turn) => [player, type, round, turn].join("/");
  for (const clip of clips) {
    if (socialIds.has(clip.requestId)) byRequest.set(clip.requestId, clip.id);
    else regular.set(key(clip.playerId, clip.type, clip.round, clip.turn), clip.id);
  }
  const add = (round, heading, text, clipId) => rows.push({ heading: `第 ${round} 轮 · ${heading}`, text, clipId });
  if (state.speechHistory) {
    const votes = Map.groupBy(state.votes, vote => vote.round);
    const speeches = Map.groupBy(state.speechHistory, speech => speech.round);
    for (const [round, entries] of speeches) {
      for (const { playerId, text } of entries) {
        add(round, name(playerId), text, regular.get(key(playerId, INTERACTION_SPEAK, round)));
      }
      for (const vote of votes.get(round) ?? []) {
        const result = vote.eliminatedIds.length ? vote.eliminatedIds.map(name).join("、") + "出局"
          : vote.runoff ? "无人出局" : "进入加投";
        const details = vote.votes.map(({ playerId, targetId }) => name(playerId) + " → " + name(targetId));
        add(round, (vote.runoff ? "加投" : "投票") + " · " + result, details.join("，"));
      }
    }
  } else {
    const guesses = new Map(state.guessHistory.map(item => [item.turn, item]));
    const comments = Map.groupBy(social.filter(item => item.topic === "comment"), item => item.turn);
    const questions = [...state.qaHistory];
    if (state.currentQuestion && questions.at(-1)?.turn !== state.currentQuestion.turn) questions.push(state.currentQuestion);
    for (const { turn, round, questionerId, targetId, question, answers } of questions) {
      add(round, name(questionerId) + " 问 " + (targetId ? name(targetId) : "全体"), question,
        regular.get(key(questionerId, HedbanzDecisionType.AskQuestion, round, turn)));
      for (const { playerId, answer } of answers) {
        add(round, name(playerId) + " 回答", answer,
          regular.get(key(playerId, HedbanzDecisionType.AnswerQuestion, round, turn)));
      }
      const guess = guesses.get(turn);
      if (guess) add(round, name(questionerId) + " 猜词", guess.guess === null ? "本轮跳过"
        : `「${guess.guess}」${guess.correct ? "猜对了" : "猜错了，剩余 " + guess.remainingGuesses + " 次机会"}`);
      for (const comment of comments.get(turn) ?? []) {
        add(round, name(comment.playerId) + " 点评 " + name(comment.targetId), comment.text, byRequest.get(comment.requestId));
      }
    }
  }
  for (const item of social) {
    if (item.topic === "reflection") rows.push({
      heading: "感言 · " + name(item.playerId), text: item.text, clipId: byRequest.get(item.requestId),
    });
  }
  return rows;
}

/** 只追加新条目，用户翻看较早内容时不强制滚动。 */
export function renderHistory(rows, replay) {
  const list = byId("history-content");
  const follow = list.scrollHeight - list.clientHeight - list.scrollTop < 32;
  if (!rows.length) {
    list.replaceChildren(element("li", "setting-note", "发言和行动会按顺序显示在这里。"));
    return;
  }
  if (list.firstElementChild?.classList.contains("setting-note")) list.replaceChildren();
  for (const { heading, text, clipId } of rows.slice(list.childElementCount)) {
    const item = element("li", "history-item");
    const header = element("div", "voice-history");
    header.append(element("strong", "", heading));
    if (clipId) header.append(button("重播", () => replay(clipId), "button button-quiet"));
    item.append(header, element("p", "", text));
    list.append(item);
  }
  if (follow) list.scrollTop = list.scrollHeight;
}
