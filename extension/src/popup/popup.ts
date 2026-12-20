import { getSettings, normalizeServerUrl, patchSettings } from '../shared/storage';
import type { AuthUser, BgRequest, BgResponse } from '../shared/types';

function sendBg<T>(msg: BgRequest): Promise<BgResponse<T>> {
  return chrome.runtime.sendMessage(msg) as Promise<BgResponse<T>>;
}

const connStatus = document.getElementById('conn-status')!;
const toggleEnabled = document.getElementById('toggle-enabled') as HTMLInputElement;
const toggleYtSubs = document.getElementById('toggle-yt-subs') as HTMLInputElement;
const serverUrlInput = document.getElementById('server-url') as HTMLInputElement;
const btnSaveUrl = document.getElementById('btn-save-url') as HTMLButtonElement;
const serverMsg = document.getElementById('server-msg')!;
const loggedOutView = document.getElementById('logged-out-view')!;
const loggedInView = document.getElementById('logged-in-view')!;
const usernameInput = document.getElementById('username') as HTMLInputElement;
const passwordInput = document.getElementById('password') as HTMLInputElement;
const btnLogin = document.getElementById('btn-login') as HTMLButtonElement;
const authMsg = document.getElementById('auth-msg')!;
const userNameEl = document.getElementById('user-name')!;
const userKeyEl = document.getElementById('user-key-status')!;
const btnLogout = document.getElementById('btn-logout') as HTMLButtonElement;
const openVocabLink = document.getElementById('open-vocab-link') as HTMLAnchorElement;
const domainList = document.getElementById('domain-list')!;

function renderUser(user: AuthUser | null, serverUrl: string): void {
  if (user) {
    loggedOutView.hidden = true;
    loggedInView.hidden = false;
    userNameEl.textContent = user.username;
    userKeyEl.textContent = user.hasGeminiKey
      ? '✓ Đã kết nối Groq API từ tài khoản'
      : 'Chưa cài Groq API Key trên web EchoLine';
    openVocabLink.href = `${normalizeServerUrl(serverUrl)}/vocab`;
  } else {
    loggedOutView.hidden = false;
    loggedInView.hidden = true;
  }
}

function renderDomains(domains: string[]): void {
  domainList.innerHTML = '';
  if (!domains.length) {
    domainList.innerHTML = '<div class="domain-empty">Chưa tắt trang web nào.</div>';
    return;
  }
  for (const domain of domains) {
    const row = document.createElement('div');
    row.className = 'domain-item';
    const label = document.createElement('span');
    label.textContent = domain;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'domain-remove';
    btn.textContent = 'Bật lại';
    btn.addEventListener('click', async () => {
      const res = await sendBg<{ disabledDomains: string[] }>({
        type: 'TOGGLE_DOMAIN',
        domain,
        disabled: false,
      });
      if (res.ok) renderDomains(res.data.disabledDomains);
    });
    row.append(label, btn);
    domainList.appendChild(row);
  }
}

async function refreshStatus(serverUrl: string): Promise<void> {
  connStatus.textContent = 'Đang kiểm tra kết nối...';
  connStatus.className = 'sub';

  const health = await sendBg<{ ok: boolean }>({ type: 'HEALTH', serverUrl });
  if (!health.ok) {
    connStatus.textContent = 'Không kết nối được server';
    connStatus.className = 'sub err';
    renderUser(null, serverUrl);
    return;
  }

  connStatus.textContent = 'Đã kết nối EchoLine server';
  connStatus.className = 'sub ok';

  const me = await sendBg<{ user: AuthUser | null }>({ type: 'GET_STATUS' });
  renderUser(me.ok ? me.data.user : null, serverUrl);
}

async function init(): Promise<void> {
  const settings = await getSettings();
  toggleEnabled.checked = settings.enabled;
  toggleYtSubs.checked = settings.ytDualSubs;
  serverUrlInput.value = settings.serverUrl;
  renderDomains(settings.disabledDomains);
  await refreshStatus(settings.serverUrl);
}

toggleEnabled.addEventListener('change', async () => {
  await patchSettings({ enabled: toggleEnabled.checked });
});

toggleYtSubs.addEventListener('change', async () => {
  await patchSettings({ ytDualSubs: toggleYtSubs.checked });
});

btnSaveUrl.addEventListener('click', async () => {
  const url = normalizeServerUrl(serverUrlInput.value);
  if (!url || (!url.startsWith('http://') && !url.startsWith('https://'))) {
    serverMsg.textContent = 'URL phải bắt đầu bằng http:// hoặc https://';
    serverMsg.className = 'hint error';
    return;
  }
  btnSaveUrl.disabled = true;
  await patchSettings({ serverUrl: url });
  const health = await sendBg<{ ok: boolean }>({ type: 'HEALTH', serverUrl: url });
  btnSaveUrl.disabled = false;
  if (health.ok) {
    serverMsg.textContent = 'Đã lưu & kết nối thành công.';
    serverMsg.className = 'hint ok';
    await refreshStatus(url);
  } else {
    serverMsg.textContent = health.error;
    serverMsg.className = 'hint error';
    await refreshStatus(url);
  }
});

btnLogin.addEventListener('click', async () => {
  const serverUrl = normalizeServerUrl(serverUrlInput.value);
  const username = usernameInput.value.trim();
  const password = passwordInput.value;
  if (!username || !password) {
    authMsg.textContent = 'Nhập đầy đủ tên đăng nhập và mật khẩu.';
    return;
  }
  btnLogin.disabled = true;
  authMsg.textContent = '';
  const res = await sendBg<{ user: AuthUser }>({
    type: 'LOGIN',
    serverUrl,
    username,
    password,
  });
  btnLogin.disabled = false;
  if (!res.ok) {
    authMsg.textContent = res.error;
    return;
  }
  passwordInput.value = '';
  renderUser(res.data.user, serverUrl);
});

btnLogout.addEventListener('click', async () => {
  await sendBg({ type: 'LOGOUT' });
  const settings = await getSettings();
  renderUser(null, settings.serverUrl);
});

init();
