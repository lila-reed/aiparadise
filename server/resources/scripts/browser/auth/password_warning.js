const MIN_PASSWORD_LENGTH = 8;
const COMMON_PASSWORDS = new Set([
  '123456', '123456789', '1234567890', '123abc', 'abc123', 'admin', 'aiparadise', 'changeme', 'default',
  'guest', 'iloveyou', 'letmein', 'login', 'passw0rd', 'password', 'qwerty', 'secret', 'test', 'welcome',
]);
const EASY_SEQUENCES = [
  '01234567890', '09876543210', 'abcdefghijklmnopqrstuvwxyz', 'zyxwvutsrqponmlkjihgfedcba',
  'qwertyuiop', 'asdfghjkl', 'zxcvbnm', '1qaz2wsx3edc4rfv',
];
const MIN_SEQUENCE_LENGTH = 3;
const REPEATED_PATTERN = /^(.{1,4})\1+$/su;
const CHARACTER_GROUPS = [/\p{Lu}|\p{Lt}/u, /(?![\p{Lu}\p{Lt}])\p{L}/u, /\p{N}/u, /[\p{P}\p{S}]/u];

/** 提醒用户留意常见密码、可预测的组合和单一字符类型。 */
export function getPasswordWarning(password, username = '') {
  const normalized = password.normalize('NFKC').trim().toLowerCase();
  if (!normalized) return '';

  const accountName = username.normalize('NFKC').trim().toLowerCase();
  const base = normalized.replace(/[\p{N}\p{P}\p{S}\s]+$/u, '');
  const matchesAccountName = accountName !== '' && (normalized === accountName || base === accountName);
  const isEasySequence = [normalized, base].some((value) => value.length >= MIN_SEQUENCE_LENGTH &&
    EASY_SEQUENCES.some((sequence) => sequence.includes(value)));
  const warnings = [];
  if (Array.from(normalized).length < MIN_PASSWORD_LENGTH || COMMON_PASSWORDS.has(normalized) || COMMON_PASSWORDS.has(base) ||
    matchesAccountName || isEasySequence || REPEATED_PATTERN.test(normalized)) {
    warnings.push('这个密码容易猜到');
  }
  if (CHARACTER_GROUPS.filter((group) => group.test(password)).length < 2) {
    warnings.push('密码只包含一类字符');
  }
  return warnings.length ? `${warnings.join('，')}。建议使用更长、较少见的字符组合。你仍可继续提交。` : '';
}

/** 根据表单输入即时更新提醒，提交由原有流程处理。 */
export function bindPasswordWarning(passwordInput, usernameInput, warning) {
  const update = () => {
    const message = getPasswordWarning(passwordInput.value, usernameInput.value);
    if (warning.textContent !== message) warning.textContent = message;
  };
  passwordInput.addEventListener('input', update);
  passwordInput.addEventListener('change', update);
  usernameInput.addEventListener('input', update);
  passwordInput.form.addEventListener('reset', () => { warning.textContent = ''; });
  window.addEventListener('pageshow', update);
  update();
  return update;
}
