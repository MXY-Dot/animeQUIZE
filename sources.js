// Источники кадров и страница настроек.
// Сезон и серия всегда выбираются по данным Shikimori (app.js), а сам кадр берётся
// из источника, выбранного в настройках. Если он не сработал — из резервных по порядку.
//
// Все источники снимают кадр ТОЧНО по выбранной минуте и секунде — из видео серии.
// Сервисы, которые отдают только готовые картинки (без времени), сюда не входят.
// Если главный источник не сработал — по очереди пробуются отмеченные резервные.

const SOURCES = [
  { id: 'anilibria', name: 'AniLibria', kind: 'time',
    desc: 'Видео серий с русской озвучкой — кадр по точному времени (сезон, серия, минута, секунда).' },
  { id: 'animevost', name: 'AnimeVost', kind: 'time',
    desc: 'Видео серий с русской озвучкой AnimeVost — кадр по точному времени. Другой каталог: выручит, если на AniLibria аниме нет.' },
  { id: 'anilibria-mirror', name: 'AniLibria — зеркало', kind: 'time',
    desc: 'Тот же каталог AniLibria через другой адрес (aniliberty.top) — если основной не открывается.' },
  { id: 'animevost-mirror', name: 'AnimeVost — зеркало', kind: 'time',
    desc: 'Тот же каталог AnimeVost через другой адрес (api.animetop.info) — если основной не открывается.' },
  { id: 'file', name: 'Свой видеофайл', kind: 'time',
    desc: 'Серия с вашего устройства — кадр по точному времени. Не зависит от серверов: самый надёжный вариант.' },
  { id: 'url', name: 'Прямая ссылка на видео', kind: 'time',
    desc: 'Ссылка на .mp4, .webm или .m3u8 — кадр по точному времени (сервер должен разрешать доступ).' },
];
const SOURCE = Object.fromEntries(SOURCES.map(s => [s.id, s]));
const KIND_BADGE = { time: '⏱ точно по времени' };
const NEEDS_INPUT = ['file', 'url']; // их нельзя пробовать автоматически как резерв
// В резерв — только источники с кадром по точному времени, которым не нужен ввод
const canReserve = id => SOURCE[id]?.kind === 'time' && !NEEDS_INPUT.includes(id);

/* ---------- Настройки: localStorage + cookie (если localStorage недоступен) ---------- */
const SETTINGS_KEY = 'aq:settings';
const SETTINGS_COOKIE = 'aq_settings';
const cookiePath = () => location.pathname.replace(/[^/]*$/, '') || '/';

function defaultSettings() {
  let q = null;
  try { q = localStorage.getItem('aq:quality'); } catch {} // старая настройка качества
  return {
    source: 'anilibria',
    fallback: true,
    reserve: ['anilibria', 'animevost', 'anilibria-mirror', 'animevost-mirror'],
    quality: ['480', '720', '1080'].includes(q) ? q : (slowNet() ? '480' : '720'),
    ver: 2, // версия набора источников (2 — добавлен AnimeVost)
  };
}

function loadSettings() {
  let s = null;
  try { s = JSON.parse(localStorage.getItem(SETTINGS_KEY)); } catch {}
  if (!s) {
    const m = document.cookie.match(/(?:^|; )aq_settings=([^;]*)/);
    if (m) try { s = JSON.parse(decodeURIComponent(m[1])); } catch {}
  }
  const d = defaultSettings();
  // Старые настройки (до AnimeVost): резерв — по-новому, остальное сохраняем
  if (s && s.ver !== d.ver) { s.reserve = d.reserve; s.ver = d.ver; }
  s = { ...d, ...(s || {}) };
  if (!SOURCE[s.source]) s.source = d.source;
  s.reserve = (Array.isArray(s.reserve) ? s.reserve : d.reserve).filter(id => SOURCE[id] && canReserve(id));
  if (!['480', '720', '1080'].includes(s.quality)) s.quality = d.quality;
  return s;
}

function saveSettings() {
  const v = JSON.stringify(settings);
  try { localStorage.setItem(SETTINGS_KEY, v); } catch {}
  document.cookie = `${SETTINGS_COOKIE}=${encodeURIComponent(v)}; max-age=${3600 * 24 * 365}; path=${cookiePath()}; SameSite=Lax`;
}

const settings = loadSettings();

/* ---------- Общие помощники ---------- */
// Ошибки: miss — в этом источнике нет данных (пробуем следующий), stop — ошибка ввода (дальше не пробуем)
const miss = msg => Object.assign(new Error(msg), { miss: true });
const stop = msg => Object.assign(new Error(msg), { stop: true });
const mmss = (m, s) => `${m}:${String(s).padStart(2, '0')}`;

async function cached(key, hours, fn) {
  const v = cacheGet(key);
  if (v !== undefined) return v;
  const r = await fn();
  cacheSet(key, r ?? null, r == null ? 24 : hours);
  return r ?? null;
}

/* ---------- AniLibria (основной адрес и зеркало) ---------- */
const libriaBase = host => `https://${host}/api/v1`;

// Часть на AniLibria по id Shikimori (кэш: неделя, «нет» — сутки; общий для зеркал)
async function findOnLibria(s, host = 'anilibria.top') {
  return cached('lib2:' + s.id, 24 * 7, async () => {
    for (const q of [s.name, s.title].filter(Boolean)) {
      const found = await getJSON(`${libriaBase(host)}/app/search/releases?query=${encodeURIComponent(q)}&include=${SEARCH_FIELDS}`);
      const hit = found.find(r => String(r.shikimori?.id) === s.id);
      if (hit) return hit.id;
    }
    return null;
  });
}

// Серия n в релизе AniLibria (список серий кэшируется на 6 часов)
async function libriaEpisode(releaseId, n, host = 'anilibria.top') {
  let rel = cacheGet('rel:' + releaseId);
  if (!rel?.episodes?.[0] || !('ordinal' in rel.episodes[0])) {
    rel = await getJSON(`${libriaBase(host)}/anime/releases/${releaseId}?include=${REL_FIELDS}`);
    cacheSet('rel:' + releaseId, rel, 6);
  }
  const eps = (rel.episodes || []).filter(e => e.hls_480 || e.hls_720 || e.hls_1080)
    .sort((x, y) => x.ordinal - y.ordinal);
  // обычно ordinal = номер серии; если нумерация сквозная — берём по порядку
  return eps.find(e => e.ordinal === n) || eps[n - 1] || null;
}

// Порядок попыток качества: выбранное, затем более лёгкие, затем более тяжёлые
const QUALITIES = ['480', '720', '1080'];
function qualityOrder(e) {
  const want = QUALITIES.indexOf($('#f-quality').value || settings.quality);
  return [...QUALITIES.slice(0, want + 1).reverse(), ...QUALITIES.slice(want + 1)]
    .filter(q => e['hls_' + q])
    .map(q => ({ url: e['hls_' + q], label: q + 'p' }));
}

const fromLibria = host => async (c, ev) => {
  ev(3, `ищу серию на ${host}…`);
  const rid = await findOnLibria(c.s, host);
  if (!rid) throw miss('этой части нет');
  const e = await libriaEpisode(rid, c.n, host);
  if (!e) throw miss(`серии ${c.n} нет`);
  if (c.t >= e.duration) throw stop(`серия ${c.n} длится ${fmt(e.duration)} — выберите время меньше`);
  let last;
  for (const q of qualityOrder(e)) {
    try {
      const frame = await grabFrame(q.url, c.t, d => d.stage && ev(d.pct, `${q.label}: ${d.stage}`));
      return { frame, label: `${c.s.title}, серия ${c.n}, ${mmss(c.min, c.sec)}`, note: q.label };
    } catch (err) {
      last = err;
      if (/чёрным/.test(err.message)) throw stop(err.message); // другое качество не поможет
      ev(5, `${q.label} не загрузилось, пробую другое качество…`);
    }
  }
  throw last || miss('нет видео');
};

/* ---------- AnimeVost (основной адрес и зеркало) ---------- */
// Связи с Shikimori по id у AnimeVost нет — сопоставляем часть по названию (рус./англ.) и году.
const VOST_TYPE = { tv: 'тв', movie: 'полнометражный фильм', ova: 'ova', ona: 'ona', special: 'тв-спэшл', tv_special: 'тв-спэшл' };
const ORDINALS = { первый: '1', второй: '2', третий: '3', четвертый: '4', пятый: '5', шестой: '6', седьмой: '7', восьмой: '8' };
const words = t => String(t || '').toLowerCase().replace(/ё/g, 'е').replace(/(\d+)(st|nd|rd|th)\b/g, '$1')
  .replace(/[^a-zа-я0-9]+/g, ' ').trim().split(' ').filter(Boolean).map(w => ORDINALS[w] || w);
const similar = (a, b) => {
  const A = words(a), B = new Set(words(b));
  if (!A.length || !B.size) return 0;
  return A.filter(w => B.has(w)).length / Math.max(A.length, B.size);
};
function vostScore(s, v) {
  const [ru, rest = ''] = String(v.title || '').split(' / ');
  const en = rest.replace(/\[.*$/, '').trim();
  let sc = Math.max(similar(s.title, ru), similar(s.english, en), similar(s.name, en));
  if (String(v.year) === String(s.year)) sc += 0.6;
  else if (s.year && v.year && Math.abs(v.year - s.year) > 1) sc -= 0.6;
  if (String(v.type || '').toLowerCase() === VOST_TYPE[s.kind]) sc += 0.2;
  return sc;
}

const vostPost = (host, path, params) => getJSON(`https://${host}/v1/${path}`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams(params).toString(),
});

// id части на AnimeVost (кэш общий для зеркал: неделя, «нет» — сутки)
async function findOnVost(s, host) {
  return cached('vost:' + s.id, 24 * 7, async () => {
    const base = s.title.split(/[:(—]/)[0].trim();
    const queries = [...new Set([s.title, base, base.replace(/\s+\d+$/, ''), s.english].filter(Boolean))].slice(0, 4);
    const seen = new Map();
    for (const q of queries) {
      const r = await vostPost(host, 'search', { name: q });
      for (const v of r.data || []) seen.set(v.id, v);
      const best = [...seen.values()].map(v => ({ v, sc: vostScore(s, v) })).sort((a, b) => b.sc - a.sc)[0];
      if (best && best.sc >= 1.2) return best.v.id;
    }
    return null;
  });
}

const fromVost = host => async (c, ev) => {
  ev(3, `ищу на ${host}…`);
  const vid = await findOnVost(c.s, host);
  if (!vid) throw miss('этой части нет');
  ev(8, 'загружаю список серий…');
  const list = await cached('vostpl:' + vid, 6, async () => {
    const p = await vostPost(host, 'playlist', { id: vid });
    return Array.isArray(p) ? p.map(x => ({ n: +(/(\d+)/.exec(x.name || '')?.[1]) || 0, std: x.std, hd: x.hd })) : null;
  });
  const eps = (list || []).filter(e => e.n && (e.std || e.hd)).sort((a, b) => a.n - b.n);
  const e = eps.find(x => x.n === c.n) || eps[c.n - 1];
  if (!e) throw miss(`серии ${c.n} нет`);
  // http-ссылки переводим на https (сервер поддерживает), иначе браузер заблокирует
  const https = u => String(u).replace(/^http:/, 'https:');
  const lowFirst = ($('#f-quality').value || settings.quality) === '480';
  const variants = (lowFirst ? [[e.std, 'SD'], [e.hd, '720p']] : [[e.hd, '720p'], [e.std, 'SD']]).filter(v => v[0]);
  let last;
  for (const [url, label] of variants) {
    try {
      const frame = await grabFrame(https(url), c.t, d => d.stage && ev(d.pct, `${label}: ${d.stage}`));
      return { frame, label: `${c.s.title}, серия ${c.n}, ${mmss(c.min, c.sec)}`, note: label };
    } catch (err) {
      last = err;
      if (/чёрным|длится/.test(err.message)) throw stop(err.message);
      ev(5, `${label} не загрузилось, пробую другое качество…`);
    }
  }
  throw last || miss('нет видео');
};

/* ---------- Получение кадра: по одному обработчику на источник ---------- */
const GETTERS = {
  'anilibria': fromLibria('anilibria.top'),
  'anilibria-mirror': fromLibria('aniliberty.top'),
  'animevost': fromVost('api.animevost.org'),
  'animevost-mirror': fromVost('api.animetop.info'),

  async file(c, ev) {
    if (!c.file) throw stop('выберите видеофайл серии');
    ev(5, 'открываю файл…');
    const frame = await grabFrame(null, c.t, d => d.stage && ev(d.pct, d.stage), c.file);
    return { frame, label: `${c.s.title}, серия ${c.n}, ${mmss(c.min, c.sec)}`, note: 'свой файл' };
  },

  async url(c, ev) {
    if (!/^https?:\/\//i.test(c.url || '')) throw stop('вставьте ссылку на видео (https://…)');
    const frame = await grabFrame(c.url, c.t, d => d.stage && ev(d.pct, d.stage));
    return { frame, label: `${c.s.title}, серия ${c.n}, ${mmss(c.min, c.sec)}`, note: 'ссылка' };
  },

};

/* ---------- Экран загадывания: выбор источника и поля под него ---------- */
function fillSourceSelect() {
  $('#f-source').innerHTML = SOURCES.map(s =>
    `<option value="${s.id}">${esc(s.name)} — ${KIND_BADGE[s.kind]}</option>`).join('');
  $('#f-source').value = settings.source;
  $('#f-quality').value = settings.quality;
  updateSourceUI();
}

function updateSourceUI() {
  const src = SOURCE[$('#f-source').value] || SOURCES[0];
  const time = src.kind === 'time', random = src.kind === 'random';
  document.querySelectorAll('.time-only').forEach(el => el.classList.toggle('hidden', !time));
  $('#lbl-episode').classList.toggle('hidden', random);
  $('#grp-file').classList.toggle('hidden', src.id !== 'file');
  $('#grp-url').classList.toggle('hidden', src.id !== 'url');
  $('#grp-quality').classList.toggle('hidden', !src.id.startsWith('anilibria'));
  $('#src-desc').textContent = (time ? '' : '⚠️ Без времени: ') + src.desc;
  $('#src-desc').classList.toggle('warn', !time);
  $('#btn-grab').textContent = time ? '📸 Взять кадр' : random ? '🎲 Случайный кадр' : '🖼 Взять кадр серии';
}

$('#f-source').onchange = () => {
  settings.source = $('#f-source').value;
  saveSettings();
  updateSourceUI();
};
$('#f-quality').onchange = () => { settings.quality = $('#f-quality').value; saveSettings(); };
$('#f-season').onchange = onSeason;
$('#f-episode').onchange = onEpisode;

function onSeason() {
  const s = pick.seasons[+$('#f-season').value];
  pick.season = s;
  $('#f-episode').innerHTML = Array.from({ length: s.episodes },
    (_, i) => `<option value="${i + 1}">${i + 1}</option>`).join('');
  onEpisode();
  // заранее ищем видео этой части на AniLibria (~40 байт), если она в выбранных источниках
  if (settings.source.startsWith('anilibria') || (settings.fallback && settings.reserve.some(id => id.startsWith('anilibria')))) {
    findOnLibria(s).catch(() => {});
  }
}

function onEpisode() {
  const s = pick.season;
  $('#ep-info').textContent = `Серий: ${s.episodes}, длительность серии ≈ ${s.duration} мин (Shikimori)`;
}

// Случайное время: примерно мимо опенинга и эндинга
$('#btn-random-time').onclick = () => {
  const s = pick?.season;
  if (!s) return;
  const total = s.duration * 60;
  const [from, to] = total > 600 ? [100, total - 150] : [5, Math.max(6, total - 5)];
  const t = Math.floor(from + Math.random() * (to - from));
  $('#f-min').value = Math.floor(t / 60);
  $('#f-sec').value = t % 60;
};

// Полоса загрузки кадра
const progress = {
  show() { $('#grab-progress').classList.remove('hidden'); this.set(0, ''); },
  hide() { setTimeout(() => $('#grab-progress').classList.add('hidden'), 400); },
  set(pct, text) {
    if (pct != null) $('#grab-progress .bar').style.width = Math.max(3, Math.min(100, pct)) + '%';
    if (text) $('#grab-status').textContent = text;
  },
};

$('#btn-grab').onclick = async () => {
  const status = $('#grab-status');
  const s = pick?.season;
  if (!s) return status.textContent = 'Сначала выберите аниме.';
  const min = +$('#f-min').value || 0, sec = +$('#f-sec').value || 0;
  const c = {
    s, seasons: pick.seasons, n: +$('#f-episode').value || 1, min, sec, t: min * 60 + sec,
    file: $('#f-file').files[0], url: $('#f-url').value.trim(),
  };
  const main = $('#f-source').value;
  if (SOURCE[main].kind === 'time' && c.t > s.duration * 60 + 60) {
    return status.textContent = `По Shikimori серия длится около ${s.duration} мин.`;
  }
  const order = [main, ...(settings.fallback ? settings.reserve.filter(id => id !== main && canReserve(id)) : [])];

  const btn = $('#btn-grab');
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = '⏳ Беру кадр…';
  resetPreview();
  progress.show();
  const errors = [];
  try {
    for (const id of order) {
      const src = SOURCE[id];
      const prefix = errors.length ? `${errors.at(-1)} → пробую ${src.name}. ` : '';
      progress.set(2, prefix + `${src.name}…`);
      try {
        const r = await GETTERS[id](c, (pct, text) => progress.set(pct, prefix + `${src.name}: ${text}`));
        Object.assign(round, { frame: r.frame, min, sec, source: r.label });
        progress.set(100, 'Готово');
        $('#preview').src = r.frame;
        $('#preview').classList.remove('hidden');
        $('#btn-send').classList.remove('hidden');
        const fell = errors.length ? ` Основной источник не сработал (${errors.join('; ')}).` : '';
        status.textContent = `Кадр готов — ${src.name}${r.note ? ', ' + r.note : ''}.${fell} Не нравится — возьмите снова.`;
        return;
      } catch (err) {
        errors.push(`${src.name}: ${err.message}`);
        logError('frame:' + id, err, { anime: s.id, ep: c.n, t: c.t, quality: $('#f-quality').value },
          err.stop || err.miss ? 'warn' : 'error');
        if (err.stop) break;
      }
    }
    status.textContent = 'Не удалось взять кадр — ' + errors.join('; ') +
      '. Выберите другой источник выше или в ⚙️ настройках (там же есть проверка).';
  } finally {
    progress.hide();
    btn.disabled = false;
    btn.textContent = label;
  }
};

/* ---------- Страница настроек ---------- */
let settingsReturn = 'screen-mode';

function openSettings() {
  const cur = [...document.querySelectorAll('.screen')].find(s => !s.classList.contains('hidden'));
  if (cur && cur.id !== 'screen-settings') settingsReturn = cur.id;
  renderSettings();
  show('screen-settings');
}

function renderSettings() {
  $('#set-sources').innerHTML = SOURCES.map((s, i) => `
    <div class="src-row">
      <label class="src-main">
        <input type="radio" name="set-main" value="${s.id}" ${settings.source === s.id ? 'checked' : ''}>
        <span><b>${i + 1}. ${esc(s.name)}</b> <span class="badge">${KIND_BADGE[s.kind]}</span><br>
        <span class="hint">${esc(s.desc)}</span></span>
      </label>
      ${!canReserve(s.id) ? '<span class="hint src-res">только вручную</span>' : `
      <label class="src-res"><input type="checkbox" data-reserve="${s.id}" ${settings.reserve.includes(s.id) ? 'checked' : ''}> резерв</label>`}
    </div>`).join('');
  $('#set-fallback').checked = settings.fallback;
  $('#set-quality').value = settings.quality;

  $('#set-sources').querySelectorAll('input[name="set-main"]').forEach(r => r.onchange = () => {
    settings.source = r.value; saveSettings(); fillSourceSelect();
  });
  $('#set-sources').querySelectorAll('input[data-reserve]').forEach(ch => ch.onchange = () => {
    // порядок резерва — как в списке
    settings.reserve = SOURCES.map(s => s.id).filter(id =>
      id === ch.dataset.reserve ? ch.checked : settings.reserve.includes(id));
    saveSettings();
  });
}

$('#set-fallback').onchange = () => { settings.fallback = $('#set-fallback').checked; saveSettings(); };
$('#set-quality').onchange = () => { settings.quality = $('#set-quality').value; saveSettings(); fillSourceSelect(); };
$('#btn-settings').onclick = openSettings;
$('#link-settings').onclick = e => { e.preventDefault(); openSettings(); };
$('#btn-settings-back').onclick = () => show(settingsReturn);
$('#btn-settings-reset').onclick = () => {
  if (!confirm('Вернуть настройки по умолчанию?')) return;
  Object.assign(settings, defaultSettings());
  saveSettings(); renderSettings(); fillSourceSelect();
};

/* ---------- Проверка: браузер и каждый источник (для поиска проблем на телефонах) ---------- */
$('#btn-diag').onclick = async () => {
  const out = $('#diag-out');
  const btn = $('#btn-diag');
  btn.disabled = true;
  out.innerHTML = '';
  const row = name => {
    const el = document.createElement('div');
    el.className = 'diag-row';
    el.innerHTML = `<span>⏳</span><b>${esc(name)}</b><span class="hint"></span>`;
    out.appendChild(el);
    return (ok, text) => {
      el.firstChild.textContent = ok === null ? 'ℹ️' : ok ? '✅' : '❌';
      el.lastChild.textContent = text;
    };
  };
  const timed = async (name, fn) => {
    const set = row(name);
    const t0 = performance.now();
    try { set(true, `${await fn() || 'работает'} · ${Math.round(performance.now() - t0)} мс`); }
    catch (e) { set(false, e.message || String(e)); logError('diag:' + name, e); }
  };

  row('Браузер')(null, navigator.userAgent);
  row('Видео (MediaSource)')(!!(window.MediaSource || window.ManagedMediaSource),
    window.MediaSource || window.ManagedMediaSource ? 'есть' : 'нет — браузер не умеет потоковое видео; используйте «Свой видеофайл»');

  await timed('Плеер кадров (iframe + hls.js)', async () => {
    const g = warmGrabber();
    await withTimeout(g.ready, 20000, 'не загрузился за 20 с — проверьте интернет или блокировщик рекламы');
    const i = g.info || {};
    if (!i.hlsLoaded) throw new Error('hls.js не загрузился (cdn.jsdelivr.net недоступен?)');
    if (!i.hlsSupported && !i.nativeHls) throw new Error('браузер не умеет HLS-видео');
    return `hls.js: ${i.hlsSupported ? 'да' : 'нет'}, нативный HLS: ${i.nativeHls ? 'да' : 'нет'}`;
  });

  const ping = (url, opts) => getJSON(url, opts, { timeout: 15000, retries: 0 }).then(() => 'отвечает');
  const checks = [
    ['AniLibria (anilibria.top)', () => ping('https://anilibria.top/api/v1/app/search/releases?query=naruto&include=id')],
    ['AniLibria — зеркало (aniliberty.top)', () => ping('https://aniliberty.top/api/v1/app/search/releases?query=naruto&include=id')],
    ['AnimeVost (api.animevost.org)', () => ping('https://api.animevost.org/v1/last?page=1&quantity=1')],
    ['AnimeVost — зеркало (api.animetop.info)', () => ping('https://api.animetop.info/v1/last?page=1&quantity=1')],
    ['Shikimori (сезоны и серии)', () => shikiQuery('{animes(limit:1){id}}').then(() => 'отвечает')],
  ];
  for (const [name, fn] of checks) await timed(name, fn);

  // Настоящий кадр из видео AniLibria: «Ванпанчмен», 1 серия, 1:00, 480p
  await timed('Тест кадра из видео AniLibria', async () => {
    const rel = await getJSON('https://anilibria.top/api/v1/anime/releases/1210?include=episodes.ordinal,episodes.hls_480');
    const e = rel.episodes.find(x => x.ordinal === 1);
    const frame = await grabFrame(e.hls_480, 60, () => {});
    const img = document.createElement('img');
    img.src = frame;
    img.className = 'diag-img';
    out.appendChild(img);
    return 'кадр получен';
  });
  // Настоящий кадр из видео AnimeVost: «Ванпанчмен», 1 серия, 1:00
  await timed('Тест кадра из видео AnimeVost', async () => {
    const p = await vostPost('api.animevost.org', 'playlist', { id: 1468 });
    const e = p.find(x => /^1\D/.test(x.name)) || p[0];
    const frame = await grabFrame(String(e.std || e.hd).replace(/^http:/, 'https:'), 60, () => {});
    const img = document.createElement('img');
    img.src = frame;
    img.className = 'diag-img';
    out.appendChild(img);
    return 'кадр получен';
  });
  btn.disabled = false;
};

fillSourceSelect();
