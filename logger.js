// Журнал ошибок: все ошибки всех игроков — в один общий лог.
// Отправка — на ntfy.sh (бесплатно, без регистрации, с CORS) в топик LOG_TOPIC.
// ntfy хранит сообщения 12 часов; страница logs.html забирает их и копит архив навсегда.
// В лог НЕ попадают имена игроков и списки аниме — только техническая информация.
const LOG_TOPIC = 'animequiz-errlog-7Kq2Xm9vB4rT';
const LOG_URL = 'https://ntfy.sh/' + LOG_TOPIC;
const APP_VERSION = '15';

const logState = {
  session: Math.random().toString(36).slice(2, 10), // id вкладки — чтобы связать ошибки одного игрока
  sent: 0,
  recent: new Map(), // текст -> время (не шлём одно и то же чаще раза в минуту)
};

function deviceInfo() {
  const ua = navigator.userAgent;
  const m = /Android [\d.]+; ([^;)]+)/.exec(ua) || /\(([^;)]+);/.exec(ua);
  const br = /(YaBrowser|MiuiBrowser|SamsungBrowser|OPR|Edg|Firefox|Chrome|Safari)\/([\d.]+)/.exec(ua);
  return { device: m ? m[1].trim() : '?', browser: br ? br[1] + ' ' + br[2].split('.')[0] : '?' };
}

// where — где случилось (например, 'frame:anilibria'), err — Error или текст, extra — подробности
function logError(where, err, extra = {}, level = 'error') {
  try {
    const msg = String(err?.message || err || 'неизвестная ошибка').slice(0, 500);
    const key = where + '|' + msg;
    const now = Date.now();
    if (now - (logState.recent.get(key) || 0) < 60000) return; // дубль
    logState.recent.set(key, now);
    if (logState.sent >= 40) return; // не больше 40 записей за сессию
    logState.sent++;

    const screen = [...document.querySelectorAll('.screen')].find(s => !s.classList.contains('hidden'))?.id || '';
    const entry = {
      t: new Date().toISOString(), level, where, msg,
      stack: String(err?.stack || '').split('\n').slice(0, 6).join('\n').slice(0, 900),
      extra, screen,
      mode: typeof mode !== 'undefined' ? mode : '',
      net: navigator.connection ? `${navigator.connection.effectiveType || ''} ${navigator.connection.downlink || ''}Mb` : '',
      ...deviceInfo(), ua: navigator.userAgent.slice(0, 300),
      lang: navigator.language, v: APP_VERSION, s: logState.session,
    };
    let body = JSON.stringify(entry);
    if (body.length > 3800) { entry.stack = ''; entry.ua = entry.ua.slice(0, 120); body = JSON.stringify(entry).slice(0, 3800); }

    // копия у себя (последние 100) — видна в настройках, даже если интернета нет
    try {
      const local = JSON.parse(localStorage.getItem('aq:errlog') || '[]');
      local.push(entry);
      localStorage.setItem('aq:errlog', JSON.stringify(local.slice(-100)));
    } catch {}

    fetch(LOG_URL, { method: 'POST', body, keepalive: true, headers: { Title: `${level}: ${where}` } })
      .catch(() => { try { navigator.sendBeacon?.(LOG_URL, body); } catch {} });
  } catch { /* логгер никогда не должен ломать игру */ }
}

// Любые непойманные ошибки JS
addEventListener('error', e => {
  if (e.target && e.target !== window && (e.target.src || e.target.href)) {
    // не загрузился скрипт/стиль/картинка
    const url = e.target.src || e.target.href;
    if (!/^(SCRIPT|LINK)$/.test(e.target.tagName)) return; // картинки (постеры, превью) — не ошибки игры
    logError('resource', 'не загрузилось: ' + e.target.tagName.toLowerCase() + ' ' + String(url).slice(0, 200));
    return;
  }
  logError('js', e.error || e.message, { file: String(e.filename || '').split('/').pop(), line: e.lineno, col: e.colno });
}, true);

addEventListener('unhandledrejection', e => {
  const r = e.reason;
  if (r?.name === 'AbortError') return;
  logError('promise', r);
});

// console.error тоже в лог
const _consoleError = console.error.bind(console);
console.error = (...args) => {
  _consoleError(...args);
  logError('console', args.map(a => a?.message || (typeof a === 'string' ? a : JSON.stringify(a))).join(' ').slice(0, 500));
};
