/** 每个账号、每款游戏只保留最近一份创建表单。浏览历史或自动刷新不会触发保存。 */
export function competitionPreferences(game, snapshot, fields = ['setup']) {
  const forms = fields.map(id => document.getElementById(id));
  let key;
  function save() {
    if (!key || forms.some(form => form.hidden || form.querySelector('input[type=number]:invalid:not(:disabled)'))) return;
    try {
      const data = snapshot();
      if (data) localStorage.setItem(key, JSON.stringify(data));
    } catch {
      // 禁用本地存储或空间不足时仍可正常报名。
    }
  }
  for (const form of forms) for (const type of ['input', 'change', 'click']) form.addEventListener(type, event => {
    if (type !== 'click' || event.target.closest('button')) save();
  });
  return {
    identify(user) {
      key = user?.userId ? 'aiparadise:competition:v1:' + game + ':' + user.userId : undefined;
    },
    save,
    restore(apply) {
      if (!key) return false;
      try {
        const value = JSON.parse(localStorage.getItem(key));
        if (!value) return false;
        apply(value);
        return true;
      } catch {
        // 旧格式或损坏的草稿不应阻止打开创建页。
        return false;
      }
    },
  };
}
