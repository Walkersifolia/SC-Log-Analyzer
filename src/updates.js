import { button } from './ui.js';

const key = 'sc-logbook.updates';
const interval = 24 * 60 * 60 * 1000;

// 日志跟随和版本检查互不触发。关闭存储时默认不联网，手动检查仍可用。
export function autoCheckDue(settings, now) {
  if (settings?.enabled !== true) return false;
  const last = settings.lastAttempt;
  return !Number.isFinite(last) || last > now || now - last >= interval;
}

// Render a small, inert subset of Markdown. Never load remote images, HTML or links.
export function releaseLines(text) {
  const cap = 12000;
  if (!text?.trim()) return [{ tag: 'p', text: text == null ? '未能加载更新说明，可查看 GitHub 发布页。' : '此版本未填写更新说明。' }];
  const lines = [];
  for (let value of text.slice(0, cap).replace(/\r\n?/g, '\n').split('\n')) {
    value = value.trim();
    if (!value || /^---+$/.test(value)) continue;
    const heading = /^#{1,6}\s+/.test(value);
    const bullet = /^[-*+]\s+/.test(value);
    const line = value.replace(/^#{1,6}\s+|^[-*+]\s+/, '')
      .replace(/!?\[([^\]\n]{1,256})\]\([^()\n]{1,2048}\)/g, '$1')
      .replace(/\*\*([^*]+)\*\*|`([^`]+)`/g, '$1$2');
    lines.push({ tag: heading ? 'h4' : 'p', text: (bullet ? '•  ' : '') + line });
  }
  if (text.length > cap) lines.push({ tag: 'p', text: '说明较长，请在发布页继续阅读。' });
  return lines;
}

function readPreferences() {
  try {
    const p = JSON.parse(localStorage.getItem(key));
    return { enabled: p?.enabled === true, lastAttempt: p?.lastAttempt, skip: p?.skip };
  } catch {
    return { enabled: false };
  }
}

export function createUpdatePanel(send, notify, openPanel) {
  const badge = document.querySelector('#about');
  const dialog = document.querySelector('#menu');
  let state = { phase: 'idle', message: '可从 GitHub 检查正式版本。' };
  let panel;
  let dismissed = false;
  let pending = false;
  let warning = '';
  function showWhenFree() {
    if (!pending) return;
    if (dialog.open && !panel?.isConnected) return;
    pending = false;
    if (!dialog.open) mount(openPanel());
    else render();
  }
  dialog.addEventListener('close', showWhenFree);
  function save(patch) {
    try {
      localStorage.setItem(key, JSON.stringify({ ...readPreferences(), ...patch }));
      return true;
    } catch {
      return false;
    }
  }
  function render() {
    const { phase, version, installable, message, progress } = state;
    const prefs = readPreferences();
    const offer = phase === 'new';
    const canInstall = offer && installable && !!state.target && !!state.confirmation;
    const busy = phase === 'checking' || phase === 'downloading' || phase === 'installing';
    const visible = offer && !dismissed && version !== prefs.skip;
    badge.classList.toggle('available', visible || phase === 'downloading');
    badge.textContent = visible ? `新版 v${version}` : phase === 'downloading' ? '更新中…' : '关于';
    if (!panel?.isConnected) return;
    const item = (selector) => panel.querySelector(selector);
    item('strong').textContent = message;
    item('#updateWarning').hidden = !warning;
    item('#updateWarning').textContent = warning;
    item('#releaseInfo').hidden = !(offer || phase === 'current');
    item('#releaseVersion').textContent = `v${version} 更新内容`;
    item('#installed').textContent = state.current ? `当前版本 v${state.current}` : '';
    item('#releaseNotes').replaceChildren(...(offer || phase === 'current' ? releaseLines(state.notes) : []).map((line) => {
      const el = document.createElement(line.tag);
      el.textContent = line.text;
      return el;
    }));
    item('#confirmTarget').hidden = !canInstall;
    item('#targetPath').textContent = canInstall ? state.target : '';
    item('progress').hidden = phase !== 'downloading';
    if (progress == null) item('progress').removeAttribute('value');
    else item('progress').value = progress;
    item('#manualOnly').hidden = !offer || canInstall;
    item('#manualOnly').textContent = state.manualReason || (state.hasAsset === false ? '此版本缺少 Windows 便携版附件，请查看发布页。' :
      state.hasAsset == null ? '未确认发布附件，请从发布页手动更新。' : '当前副本没有可验证的发布签名。请从发布页下载新版，退出后替换原程序。');
    item('#autoCheck').checked = prefs.enabled;
    item('[data-update="check"]').disabled = busy;
    item('[data-update="check"]').hidden = phase === 'installing' || phase === 'downloading' || (offer && dialog.dataset.name === 'release');
    item('[data-update="page"]').hidden = busy;
    item('[data-update="page"]').classList.toggle('accent', offer && !canInstall);
    item('[data-update="page"]').textContent = offer && !canInstall && state.hasAsset !== false ? '到发布页下载' : '查看发布页';
    item('[data-update="install"]').hidden = !canInstall;
    item('[data-update="install"]').disabled = !canInstall;
    item('[data-update="later"]').hidden = !offer;
    item('[data-update="skip"]').hidden = !offer;
    item('[data-update="skip"]').textContent = version === prefs.skip ? '恢复提醒' : '跳过该版本';
    item('[data-update="cancel"]').hidden = phase !== 'downloading';
  }
  function schedule() {
    if (!autoCheckDue(readPreferences(), Date.now()) || !save({ lastAttempt: Date.now() })) return;
    send('checkVersion', { automatic: true });
  }
  function mount(el) {
    panel = el;
    const action = (id, text, accent = false) =>
      button('update', '', text, `data-update="${id}"${accent ? ' class="accent"' : ''}`);
    panel.innerHTML = `<p id="updateWarning" hidden></p>
      <div class="release-header"><strong role="status"></strong><span id="installed"></span></div>
      <div id="releaseInfo" hidden><div id="releaseVersion"></div>
        <article tabindex="0" id="releaseNotes" aria-label="GitHub 发布说明"></article>
      </div>
      <p id="manualOnly" hidden></p>
      <div id="confirmTarget" hidden><p>点击「更新并重启」后将下载并验证新版，只替换下面这份程序，然后从原位置重启。</p><code id="targetPath"></code></div>
      <progress max="100" aria-label="下载进度" hidden></progress>
      <div class="update-actions">
        ${action('install', '更新并重启', true)}${action('page', '查看发布页')}${action('check', '立即检查')}
        ${action('cancel', '取消下载')}${action('later', '稍后')}${action('skip', '跳过该版本')}
      </div>
      <label><input type="checkbox" id="autoCheck">启动时自动检查新版本</label>
      <p>每 24 小时最多自动检查一次。仅从 GitHub 读取版本和发布说明，不上传日志、路径或身份信息。</p>`;
    panel.onchange = (e) => {
      if (e.target.id !== 'autoCheck') return;
      if (!save({ enabled: e.target.checked })) {
        e.target.checked = readPreferences().enabled;
        panel.querySelector('strong').textContent = '无法保存自动检查设置，本次更改未生效。';
      }
    };
    panel.onclick = (e) => {
      const cmd = e.target.closest('[data-update]')?.dataset.update;
      if (!cmd) return;
      if (cmd === 'check') { dismissed = false; send('checkVersion'); }
      if (cmd === 'cancel') send('cancelUpdate');
      if (cmd === 'page') send('releasePage');
      if (cmd === 'install' && e.isTrusted && dialog.open && panel.isConnected &&
          state.phase === 'new' && state.installable && state.target && state.confirmation) {
        panel.querySelector('[data-update="install"]').disabled = true;
        send('installVersion', { confirmation: state.confirmation });
      }
      if (cmd === 'later' || cmd === 'skip') {
        if (cmd === 'later') dismissed = true;
        else {
          const skip = readPreferences().skip === state.version ? '' : state.version;
          if (!save({ skip })) {
            panel.querySelector('strong').textContent = '无法保存设置，请稍后重试。';
            return;
          }
          dismissed = false;
        }
        render();
        panel.closest('dialog')?.close();
      }
    };
    render();
  }
  function receive(next) {
    state = next;
    render();
    if (next.phase === 'new' && next.automatic && next.version !== readPreferences().skip && readPreferences().enabled) {
      pending = true;
      showWhenFree();
    }
    if (next.phase === 'failed' && !next.automatic && !panel?.closest('dialog')?.open) notify(next.message, true);
  }
  return { mount, receive, schedule, warning(message) {
    warning = message;
    pending = true;
    showWhenFree();
  } };
}
