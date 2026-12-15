import { bindPasswordWarning } from './password_warning.js';
import { HOME_PAGE_PATH, login, loginAsManager, register, verifyLogin } from './session.js';

const AUTH_SUCCESS = 'auth-success';
const SUCCESS_MESSAGE = '现在，你可以创建房间或加入他人的房间进行联机游戏了';
const NOTICE_DURATION_MS = 6500;
const authEvents = new EventTarget();
let dialog;
let notice;
let noticeTimer;
let pending;
let busy = false;

/** 让会话变化后的页面继续当前流程。 */
export function onAuthSuccess(callback) {
  authEvents.addEventListener(AUTH_SUCCESS, event => callback(event.detail));
}

/** 全屏游戏内的弹窗和提示挂在全屏元素中。 */
function dialogHost() {
  return document.fullscreenElement ?? document.webkitFullscreenElement ?? document.body;
}

/** 用可关闭的消息提示登录后的联机能力。 */
function showAuthNotice() {
  if (!notice) {
    notice = document.createElement('div');
    notice.className = 'shared-auth-notice';
    notice.popover = 'manual';
    const message = document.createElement('span');
    message.setAttribute('role', 'status');
    const close = document.createElement('button');
    close.type = 'button';
    close.setAttribute('aria-label', '关闭提示');
    close.textContent = '×';
    close.addEventListener('click', () => notice.hidePopover());
    notice.append(message, close);
  }
  clearTimeout(noticeTimer);
  if (notice.matches(':popover-open')) notice.hidePopover();
  const host = dialogHost();
  if (notice.parentNode !== host) host.append(notice);
  notice.showPopover();
  notice.firstElementChild.textContent = SUCCESS_MESSAGE;
  noticeTimer = setTimeout(() => notice.hidePopover(), NOTICE_DURATION_MS);
}

/** 登陆和注册使用同一个对话框，按模式切换表单与密码自动填充类型。 */
function showForm(mode, message = '') {
  const registering = mode === 'register';
  const title = dialog.querySelector('h2');
  const forms = [...dialog.querySelectorAll('form')];
  const previous = forms.find(form => !form.hidden);
  const next = forms.find(form => form.dataset.authMode === mode);
  if (previous && previous !== next) {
    const username = previous.elements.username.value;
    previous.reset();
    next.elements.username.value = username;
  }
  title.textContent = registering ? '注册账户' : pending.manager ? '管理员登录' : '登录';
  for (const form of forms) form.hidden = form !== next;
  dialog.querySelector('[data-auth-register]').hidden = registering || pending.manager;
  dialog.querySelector('[data-auth-login]').hidden = !registering;
  dialog.querySelector('.shared-auth-error').textContent = message;
  next.elements.username.focus();
}

/** 登录成功后先校验服务器会话，再更新页面；注册成功后使用同一组凭据自动登录。 */
async function submit(event) {
  event.preventDefault();
  if (busy || !pending) return;
  const form = event.currentTarget;
  const errorText = dialog.querySelector('.shared-auth-error');
  const { username, password, confirmPassword } = Object.fromEntries(new FormData(form));
  const registering = form.dataset.authMode === 'register';
  if (registering && password !== confirmPassword) {
    errorText.textContent = '两次输入的密码不一致。';
    form.elements.confirmPassword.focus();
    return;
  }
  const request = pending;
  busy = true;
  errorText.textContent = '';
  const buttons = [...dialog.querySelectorAll('button')];
  for (const button of buttons) button.disabled = true;
  let created = false;
  try {
    if (registering) {
      await register(username.trim(), password, confirmPassword);
      created = true;
    }
    await (request.manager ? loginAsManager : login)(username.trim(), password);
    const user = await verifyLogin({ notifyExpired: false });
    if (!user.valid) throw new Error('无法确认登录状态，请重试。');
    pending = null;
    dialog.close();
    for (const form of dialog.querySelectorAll('form')) form.reset();
    showAuthNotice();
    authEvents.dispatchEvent(new CustomEvent(AUTH_SUCCESS, { detail: user }));
    request.resolve(user);
  } catch (error) {
    const message = error instanceof Error ? error.message : '操作失败，请稍后重试。';
    if (created) showForm('login', `账户已创建。自动登录失败，请登录。 ${message}`);
    else errorText.textContent = message;
  } finally {
    busy = false;
    for (const button of buttons) button.disabled = false;
  }
}

/** 只在页面第一次需要登录时挂载通用样式和对话框。 */
function createDialog() {
  const stylesheet = document.createElement('link');
  stylesheet.rel = 'stylesheet';
  stylesheet.href = '/css/auth_dialog.css';
  document.head.append(stylesheet);
  const node = document.createElement('dialog');
  node.className = 'shared-auth-dialog';
  node.setAttribute('aria-labelledby', 'shared-auth-title');
  node.innerHTML = `
    <header><h2 id="shared-auth-title">登录</h2><button type="button" data-auth-close aria-label="关闭">×</button></header>
    <p class="shared-auth-required" hidden>登录后即可继续使用当前页面。</p>
    <form data-auth-mode="login" method="post">
      <label>用户名<input name="username" autocomplete="username" maxlength="60" required></label>
      <label>密码<input name="password" type="password" autocomplete="current-password" required></label>
      <button class="shared-auth-primary" type="submit">登录</button>
    </form>
    <form data-auth-mode="register" method="post" hidden>
      <label>用户名<input name="username" autocomplete="username" maxlength="60" required></label>
      <label>密码<input name="password" type="password" autocomplete="new-password" aria-describedby="shared-auth-password-warning" required></label>
      <p id="shared-auth-password-warning" role="status"></p>
      <label>确认密码<input name="confirmPassword" type="password" autocomplete="new-password" required></label>
      <button class="shared-auth-primary" type="submit">注册并登录</button>
    </form>
    <p class="shared-auth-error" role="alert"></p>
    <footer>
      <button type="button" data-auth-register>注册</button>
      <button type="button" data-auth-login hidden>返回登录</button>
      <a href="${HOME_PAGE_PATH}" data-auth-home hidden>返回首页</a>
    </footer>`;
  const registration = node.querySelector('[data-auth-mode="register"]');
  bindPasswordWarning(registration.elements.password, registration.elements.username,
    node.querySelector('#shared-auth-password-warning'));
  for (const form of node.querySelectorAll('form')) form.addEventListener('submit', submit);
  node.querySelector('[data-auth-register]').addEventListener('click', () => showForm('register'));
  node.querySelector('[data-auth-login]').addEventListener('click', () => showForm('login'));
  node.querySelector('[data-auth-close]').addEventListener('click', () => node.close());
  node.addEventListener('cancel', event => {
    if (pending?.required || busy) event.preventDefault();
  });
  node.addEventListener('close', () => {
    if (node.open || !pending) return;
    pending.resolve(null);
    pending = null;
    for (const form of node.querySelectorAll('form')) form.reset();
  });
  return node;
}

/** 打开登录框；若页面需要身份验证，则等待成功登录才能进入。 */
export function openAuthDialog({ required = false, mode = 'login', manager = false, message = '' } = {}) {
  dialog ??= createDialog();
  if (pending) {
    pending.required ||= required;
  } else {
    let resolve;
    const promise = new Promise(complete => { resolve = complete; });
    pending = { promise, resolve, required, manager };
    dialogHost().append(dialog);
    dialog.showModal();
    showForm(manager ? 'login' : mode, message);
  }
  dialog.querySelector('[data-auth-close]').hidden = pending.required;
  dialog.querySelector('[data-auth-home]').hidden = !pending.required;
  dialog.querySelector('.shared-auth-required').hidden = !pending.required;
  return pending.promise;
}
