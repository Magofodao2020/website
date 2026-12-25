// Executor — Painel do BOPE
// Conversa com o runtime nativo embutido em http://127.0.0.1:7962..7966 (sem Node.js).
// Funciona avulso e embutido na aba "Executor" do painel (?embed=1).
'use strict';

const HELPER_PORTS = [7962, 7963, 7964, 7965, 7966];
const DEFAULT_CODE = '-- cole seu script aqui\nprint(identifyexecutor())\n';

const $ = (id) => document.getElementById(id);
const icon = (name) => {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'i');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', '#i-' + name);
  svg.appendChild(use);
  return svg;
};

let activeBase = 'http://127.0.0.1:7962';
let activePort = null;

async function fetchJsonWithTimeout(url, opts = {}, timeoutMs = 2000) {
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const r = await fetch(url, {
      headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
      ...(ctrl ? { signal: ctrl.signal } : {}),
      ...opts,
    });
    const txt = await r.text();
    try { return { status: r.status, data: JSON.parse(txt) }; }
    catch { return { status: r.status, data: { ok: r.ok, raw: txt } }; }
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function discoverHelper() {
  const order = activePort ? [activePort, ...HELPER_PORTS.filter((p) => p !== activePort)] : HELPER_PORTS;
  for (const p of order) {
    const base = `http://127.0.0.1:${p}`;
    try {
      const r = await fetchJsonWithTimeout(base + '/exec/state', { method: 'GET' }, 700);
      if (r.data && (r.data.helper === 'gerenciador-helper' || r.data.ok !== undefined)) {
        activePort = p;
        activeBase = base;
        return r.data;
      }
    } catch {}
  }
  activePort = null;
  return null;
}

const api = async (path, opts = {}, timeoutMs = 8000) => {
  if (!activePort) {
    const found = await discoverHelper();
    if (!found) throw new Error('helper offline');
  }
  try {
    const r = await fetchJsonWithTimeout(activeBase + path, opts, timeoutMs);
    return r.data;
  } catch (e) {
    const retry = await discoverHelper();
    if (!retry) throw e;
    const r2 = await fetchJsonWithTimeout(activeBase + path, opts, timeoutMs);
    return r2.data;
  }
};

// ──────────────────────── Consoles em abas ────────────────────────
let activeTab = 'local';
const MAX_ROWS = 400;

function appendLog(el, msg, cls = '', prefix = '') {
  const empty = el.querySelector('.empty');
  if (empty) empty.remove();
  const atBottom = el.scrollHeight - el.clientHeight - el.scrollTop < 24;
  const row = document.createElement('div');
  if (cls) row.className = cls;
  const t = document.createElement('span');
  t.className = 't';
  t.textContent = new Date().toLocaleTimeString();
  row.appendChild(t);
  if (prefix) {
    const s = document.createElement('span');
    s.className = 'src';
    s.textContent = prefix;
    row.appendChild(s);
  }
  row.appendChild(document.createTextNode(msg));
  el.appendChild(row);
  while (el.childElementCount > MAX_ROWS) el.firstElementChild.remove();
  if (atBottom) el.scrollTop = el.scrollHeight;
}

const log = (msg, cls = '') => appendLog($('log-local'), msg, cls);

document.querySelectorAll('.tabs .tab').forEach((btn) => {
  btn.addEventListener('click', () => {
    activeTab = btn.dataset.tab;
    document.querySelectorAll('.tabs .tab').forEach((b) => {
      const on = b === btn;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    $('log-local').hidden = activeTab !== 'local';
    $('log-game').hidden = activeTab !== 'game';
    $('log-module').hidden = activeTab !== 'module';
    if (activeTab === 'game') pollGameConsole();
    if (activeTab === 'module') pollModuleLogs();
  });
});

let gameConsoleSince = 0;
let moduleSeenCount = 0;

$('btn-clear-log').addEventListener('click', async () => {
  if (activeTab === 'local') {
    $('log-local').innerHTML = '<div class="empty">Nada por aqui ainda.</div>';
  } else if (activeTab === 'game') {
    $('log-game').innerHTML = '<div class="empty">Console do jogo limpo.</div>';
  } else if (activeTab === 'module') {
    $('log-module').innerHTML = '<div class="empty">Logs do módulo limpos.</div>';
    moduleSeenCount = 0;
    try { await api('/exec/logs/clear', { method: 'POST', body: '{}' }); } catch {}
  }
});

// ──────────────────────── Storage + Editor ────────────────────────
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} },
};

const SCRIPTS_KEY = 'bope.exec.scripts';
const DRAFT_KEY = 'bope.exec.draft';

try {
  const oldScripts = JSON.parse(sessionStorage.getItem(SCRIPTS_KEY) || 'null');
  if (oldScripts && typeof oldScripts === 'object') {
    let cur = {};
    try { cur = JSON.parse(store.get(SCRIPTS_KEY) || '{}') || {}; } catch {}
    store.set(SCRIPTS_KEY, JSON.stringify({ ...oldScripts, ...cur }));
    sessionStorage.removeItem(SCRIPTS_KEY);
  }
  const oldDraft = sessionStorage.getItem(DRAFT_KEY);
  if (oldDraft && !store.get(DRAFT_KEY)) store.set(DRAFT_KEY, oldDraft);
  sessionStorage.removeItem(DRAFT_KEY);
} catch {}

function loadScripts() { try { return JSON.parse(store.get(SCRIPTS_KEY) || '{}'); } catch { return {}; } }
function saveScripts(s) { store.set(SCRIPTS_KEY, JSON.stringify(s)); }
function loadDraft() { try { return JSON.parse(store.get(DRAFT_KEY) || 'null'); } catch { return null; } }

let scripts = loadScripts();
let currentName = null;
let monacoEditor = null;
const fallbackEl = $('editor-fallback');

function getCode() {
  if (monacoEditor) return monacoEditor.getValue();
  return fallbackEl ? fallbackEl.value : '';
}
function setCode(v) {
  if (monacoEditor) monacoEditor.setValue(v);
  else if (fallbackEl) fallbackEl.value = v;
}
function hasEditorFocus() {
  if (monacoEditor) return monacoEditor.hasTextFocus();
  return fallbackEl && document.activeElement === fallbackEl;
}
function focusEditor() {
  if (monacoEditor) monacoEditor.focus();
  else if (fallbackEl) fallbackEl.focus();
}

function saveDraft() {
  if (!monacoEditor && (!fallbackEl || fallbackEl.style.display !== 'block')) return;
  store.set(DRAFT_KEY, JSON.stringify({ code: getCode(), name: $('script-name').value, current: currentName }));
}

const draft = loadDraft();
if (draft) {
  $('script-name').value = draft.name || '';
  if (draft.current && scripts[draft.current] != null) currentName = draft.current;
}

function initialCode() {
  if (draft && typeof draft.code === 'string') return draft.code;
  if (currentName && typeof scripts[currentName] === 'string') return scripts[currentName];
  return DEFAULT_CODE;
}

function activateFallbackEditor(reason) {
  const l = $('editor-loading');
  if (l) l.remove();
  if (fallbackEl) {
    fallbackEl.value = initialCode();
    fallbackEl.style.display = 'block';
    let t;
    fallbackEl.addEventListener('input', () => { clearTimeout(t); t = setTimeout(saveDraft, 250); });
  }
  log(reason || 'editor básico ativo (Monaco offline)', 'warn');
}

function renderList() {
  const list = $('scripts-list');
  list.innerHTML = '';
  const names = Object.keys(scripts).sort();
  $('scripts-count').textContent = names.length;
  if (!names.length) {
    const e = document.createElement('div');
    e.className = 'empty';
    e.textContent = 'Nenhum script salvo.';
    list.appendChild(e);
    return;
  }
  for (const name of names) {
    const row = document.createElement('div');
    row.className = 'item' + (name === currentName ? ' active' : '');
    row.tabIndex = 0;
    const n = document.createElement('span');
    n.className = 'name';
    n.textContent = name;
    n.title = name;
    const x = document.createElement('button');
    x.className = 'x';
    x.type = 'button';
    x.title = 'Remover';
    x.setAttribute('aria-label', 'Remover ' + name);
    x.appendChild(icon('x'));
    x.addEventListener('click', (e) => {
      e.stopPropagation();
      delete scripts[name];
      saveScripts(scripts);
      if (currentName === name) { currentName = null; setCode(''); }
      renderList();
      saveDraft();
      log('removido "' + name + '"');
    });
    row.appendChild(icon('file'));
    row.appendChild(n);
    row.appendChild(x);
    const open = () => {
      currentName = name;
      setCode(scripts[name] || '');
      $('script-name').value = name;
      renderList();
      saveDraft();
    };
    row.addEventListener('click', open);
    row.addEventListener('keydown', (e) => { if (e.key === 'Enter') open(); });
    list.appendChild(row);
  }
}
renderList();

function saveCurrent() {
  const name = $('script-name').value.trim() || 'sem-nome.lua';
  scripts[name] = getCode();
  saveScripts(scripts);
  currentName = name;
  $('script-name').value = name;
  renderList();
  saveDraft();
  log('salvo "' + name + '"', 'ok');
}

if (typeof require !== 'function') {
  activateFallbackEditor('Monaco CDN indisponível — editor em modo texto ativo');
} else {
  require.config({ paths: { vs: 'https://cdn.jsdelivr.net/npm/monaco-editor@0.52.2/min/vs' } });
  require(['vs/editor/editor.main'], () => {
    monaco.languages.register({ id: 'luau' });
    monaco.languages.setMonarchTokensProvider('luau', {
      keywords: ['and', 'break', 'do', 'else', 'elseif', 'end', 'false', 'for', 'function', 'if', 'in', 'local', 'nil', 'not', 'or', 'repeat', 'return', 'then', 'true', 'until', 'while', 'continue', 'type', 'export'],
      tokenizer: {
        root: [
          [/--\[\[/, 'comment', '@blockcomment'],
          [/--.*$/, 'comment'],
          [/"([^"\\]|\\.)*"/, 'string'],
          [/'([^'\\]|\\.)*'/, 'string'],
          [/\d+\.?\d*/, 'number'],
          [/[a-zA-Z_]\w*/, { cases: { '@keywords': 'keyword', '@default': 'identifier' } }],
        ],
        blockcomment: [[/]]/, 'comment', '@pop'], [/./, 'comment']],
      },
    });
    monaco.editor.defineTheme('bope', {
      base: 'vs-dark',
      inherit: true,
      rules: [
        { token: '', foreground: 'ece9e2' },
        { token: 'keyword', foreground: 'dc2626', fontStyle: 'bold' },
        { token: 'string', foreground: 'ca9a1b' },
        { token: 'number', foreground: '60a5fa' },
        { token: 'comment', foreground: '6b6b75', fontStyle: 'italic' },
        { token: 'identifier', foreground: 'e4e4e7' },
      ],
      colors: {
        'editor.background': '#0d0d10',
        'editor.foreground': '#ece9e2',
        'editorLineNumber.foreground': '#3f3f47',
        'editorLineNumber.activeForeground': '#ca9a1b',
        'editor.lineHighlightBackground': '#141418',
        'editor.lineHighlightBorder': '#00000000',
        'editorCursor.foreground': '#ca9a1b',
        'editor.selectionBackground': '#b91c1c45',
        'editor.inactiveSelectionBackground': '#b91c1c22',
        'editorIndentGuide.background1': '#1e1e23',
        'editorWidget.background': '#131316',
        'editorWidget.border': '#26262c',
        'scrollbarSlider.background': '#21212699',
        'scrollbarSlider.hoverBackground': '#34343b',
        'scrollbarSlider.activeBackground': '#3f3f47',
      },
    });
    monacoEditor = monaco.editor.create($('editor'), {
      value: initialCode(),
      language: 'luau',
      theme: 'bope',
      automaticLayout: true,
      minimap: { enabled: false },
      fontFamily: '"Martian Mono", ui-monospace, "Cascadia Mono", Consolas, monospace',
      fontSize: 12.5,
      lineHeight: 21,
      tabSize: 4,
      padding: { top: 12, bottom: 12 },
      scrollBeyondLastLine: false,
      renderLineHighlight: 'all',
      smoothScrolling: true,
      cursorBlinking: 'smooth',
    });
    const l = $('editor-loading');
    if (l) l.remove();
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => monaco.editor.remeasureFonts());
    monacoEditor.addAction({ id: 'exec', label: 'Executar', keybindings: [monaco.KeyCode.F5], run: runScript });
    monacoEditor.addAction({ id: 'save', label: 'Salvar script', keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS], run: saveCurrent });
    let t;
    monacoEditor.onDidChangeModelContent(() => { clearTimeout(t); t = setTimeout(saveDraft, 250); });
  }, () => {
    activateFallbackEditor('Monaco CDN inacessível — usando editor básico em modo texto');
  });
}

// ──────────────────────── Ações do Executor ────────────────────────
let lastState = null;

async function runScript() {
  const body = getCode();
  if (!body.trim()) { log('script vazio', 'err'); return; }
  try {
    const j = await api('/script', { method: 'POST', body: JSON.stringify({ body }) }, 12000);
    if (j.ok) {
      const detail = j.batchId ? `batch #${j.batchId} (${j.status || 'OK'})` : 'despachado';
      log(`executado (${j.bytes || body.length} B · ${detail})`, 'ok');
    } else {
      log('falhou: ' + (j.message || j.error || 'erro desconhecido'), 'err');
    }
    if (activeTab === 'game') setTimeout(pollGameConsole, 200);
  } catch (e) {
    log('erro: ' + e.message + ' (helper offline?)', 'err');
  }
}

$('btn-run').addEventListener('click', runScript);
$('btn-save').addEventListener('click', saveCurrent);
$('script-name').addEventListener('keydown', (e) => { if (e.key === 'Enter') saveCurrent(); });
$('script-name').addEventListener('input', saveDraft);

$('btn-new').addEventListener('click', () => {
  currentName = null;
  setCode('');
  $('script-name').value = '';
  renderList();
  saveDraft();
  focusEditor();
});

window.addEventListener('keydown', (e) => {
  if (e.key === 'F5' && !hasEditorFocus()) { e.preventDefault(); runScript(); }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && !hasEditorFocus()) { e.preventDefault(); saveCurrent(); }
});

$('btn-inject').addEventListener('click', async () => {
  log('armando runtime / conectando ao bridge…');
  try {
    const r = await api('/inject', { method: 'POST', body: '{}' }, 22000);
    if (r.ok) {
      log(r.message || 'conectado', r.waitingForClient ? 'warn' : 'ok');
      refreshStatus();
    } else {
      log('falha: ' + (r.message || r.error || 'desconhecido'), 'err');
    }
  } catch (e) {
    log('erro: ' + e.message + ' (helper offline?)', 'err');
  }
});

$('btn-clean').addEventListener('click', async () => {
  try {
    const r = await api('/exec/panic', { method: 'POST', body: '{}' }, 5000);
    if (r.ok) log(r.message || 'Pânico executado: porta 7962 encerrada', 'ok');
    else log(r.message || 'não foi possível acionar pânico', 'warn');
    refreshStatus();
  } catch (e) {
    log('erro ao desarmar: ' + e.message, 'err');
  }
});

$('btn-autoexec').addEventListener('click', async () => {
  if (!lastState || !lastState.settings) return;
  const nextVal = !lastState.settings.autoExec;
  try {
    const r = await api('/exec/setting', { method: 'POST', body: JSON.stringify({ key: 'autoExec', value: nextVal }) });
    if (r.ok && r.result) {
      lastState.settings = r.result;
      updateUiFromState(lastState);
      log(`AutoExec ${nextVal ? 'ativado' : 'desativado'}`, 'ok');
    }
  } catch (e) {
    log('erro ao alternar AutoExec: ' + e.message, 'err');
  }
});

// ──────────────────────── Heartbeat & Console Polling ────────────────────────
function updateUiFromState(s) {
  const pill = $('loader-pill');
  const txt = $('loader-status');
  const banner = $('offline-banner');
  const gamePill = $('game-pill');
  const autoBtn = $('btn-autoexec');

  banner.classList.remove('show');
  pill.classList.remove('err');

  if (s.injected) {
    pill.classList.remove('idle');
    pill.classList.add('on');
    const portPart = s.bridgePort ? `:${s.bridgePort}` : '';
    const modeLbl = s.mode === 'embedded' ? 'embutido' : 'pronto';
    txt.textContent = `${modeLbl} · PID ${s.pid}${portPart}`;
  } else if (s.robloxFound) {
    pill.classList.remove('on');
    pill.classList.add('idle');
    txt.textContent = s.armed ? `aguardando bridge · PID ${s.pid}` : `cliente ativo · PID ${s.pid}`;
  } else {
    pill.classList.remove('on');
    pill.classList.add('idle');
    txt.textContent = s.armed ? `helper :${activePort} · armado` : `helper :${activePort} · cliente fechado`;
  }

  if (s.self && s.self.placeId) {
    const who = s.self.username ? `${s.self.username} · ` : '';
    gamePill.textContent = `${who}Place ${s.self.placeId}`;
    gamePill.classList.add('show');
  } else {
    gamePill.classList.remove('show');
    gamePill.textContent = '';
  }

  if (s.injected && s.settings) {
    autoBtn.style.display = 'inline-flex';
    autoBtn.classList.toggle('active', !!s.settings.autoExec);
  } else {
    autoBtn.style.display = 'none';
  }
}

async function pollGameConsole() {
  if (!lastState || !lastState.injected) return;
  try {
    const r = await api(`/exec/console?since=${gameConsoleSince}&limit=200`, { method: 'GET' }, 3000);
    if (!r.ok || !r.result) return;
    const res = r.result;
    if (typeof res.latest_seq === 'number') {
      if (res.latest_seq < gameConsoleSince) gameConsoleSince = 0;
    }
    const entries = Array.isArray(res.entries) ? res.entries : [];
    const el = $('log-game');
    for (const item of entries) {
      if (!item || (typeof item.seq === 'number' && item.seq <= gameConsoleSince)) continue;
      const t = String(item.type || 'Output');
      const cls = t === 'Error' ? 'err' : t === 'Warning' ? 'warn' : '';
      appendLog(el, String(item.text || ''), cls, `[${t}]`);
    }
    if (typeof res.latest_seq === 'number' && res.latest_seq > gameConsoleSince) {
      gameConsoleSince = res.latest_seq;
    }
  } catch {}
}

async function pollModuleLogs() {
  if (!lastState || !lastState.injected) return;
  try {
    const r = await api('/exec/logs?limit=200', { method: 'GET' }, 2000);
    if (!r.ok || !r.result || !Array.isArray(r.result.entries)) return;
    const total = Number(r.result.total) || r.result.entries.length;
    if (total === moduleSeenCount) return;
    const el = $('log-module');
    el.innerHTML = '';
    if (!r.result.entries.length) {
      el.innerHTML = '<div class="empty">Nenhum log do módulo ainda.</div>';
    } else {
      for (const e of r.result.entries) {
        const lvl = String(e.level || 'INFO');
        const cls = lvl === 'ERROR' || lvl === 'FATAL' ? 'err' : lvl === 'WARN' ? 'warn' : '';
        appendLog(el, String(e.message || e.content || ''), cls, e.source ? `[${e.source}]` : `[${lvl}]`);
      }
    }
    moduleSeenCount = total;
  } catch {}
}

async function refreshStatus() {
  try {
    const s = await api('/exec/state', { method: 'GET' }, 1500);
    lastState = s;
    updateUiFromState(s);
    if (s.injected) {
      if (activeTab === 'game') pollGameConsole();
      else if (activeTab === 'module') pollModuleLogs();
    } else {
      gameConsoleSince = 0;
      moduleSeenCount = 0;
    }
  } catch {
    lastState = null;
    $('loader-pill').classList.remove('on', 'idle');
    $('loader-pill').classList.add('err');
    $('loader-status').textContent = 'aguardando cliente';
    $('game-pill').classList.remove('show');
    $('btn-autoexec').style.display = 'none';
    $('offline-banner').classList.add('show');
  }
}

refreshStatus();
setInterval(refreshStatus, 2000);
