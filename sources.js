// Источники кадров и страница настроек.
// Сезон и серия всегда выбираются по данным Shikimori (app.js), а сам кадр берётся
// из источника, выбранного в настройках. Если он не сработал — из резервных по порядку.
//
// Виды источников:
//   time    — кадр ТОЧНО по минуте и секунде (из видео): AniLibria, зеркало, свой файл, ссылка
//   episode — готовая картинка выбранной серии, БЕЗ времени (у этих API нет видео)
//   random  — случайный скриншот выбранной части, БЕЗ времени
// Автоматический резерв — только среди источников «time»: картинка без времени
// никогда не подставится вместо точного кадра незаметно.

const SOURCES = [
  { id: 'anilibria', name: 'AniLibria', kind: 'time',
    desc: 'Видео серий с русской озвучкой — кадр по точному времени (сезон, серия, минута, секунда).' },
  { id: 'anilibria-mirror', name: 'AniLibria — зеркало', kind: 'time',
    desc: 'Тот же каталог через другой адрес (aniliberty.top) — если основной не открывается.' },
  { id: 'file', name: 'Свой видеофайл', kind: 'time',
    desc: 'Серия с вашего устройства — кадр по точному времени. Не зависит от серверов: самый надёжный вариант.' },
  { id: 'url', name: 'Прямая ссылка на видео', kind: 'time',
    desc: 'Ссылка на .mp4, .webm или .m3u8 — кадр по точному времени (сервер должен разрешать доступ).' },
  { id: 'kitsu', name: 'Kitsu', kind: 'episode',
    desc: 'Готовая картинка выбранной серии из базы Kitsu — минута и секунда не учитываются.' },
  { id: 'anilist', name: 'AniList', kind: 'episode',
    desc: 'Готовая картинка выбранной серии (из Crunchyroll) — минута и секунда не учитываются.' },
  { id: 'jikan', name: 'MyAnimeList (Jikan)', kind: 'episode',
    desc: 'Готовая картинка выбранной серии из MyAnimeList — минута и секунда не учитываются.' },
  { id: 'tvmaze', name: 'TVmaze', kind: 'episode',
    desc: 'Готовая картинка выбранной серии (только ТВ-сезоны) — минута и секунда не учитываются.' },
  { id: 'shikimori', name: 'Shikimori — скриншоты', kind: 'random',
    desc: 'Случайный скриншот выбранной части — серия, минута и секунда не учитываются.' },
  { id: 'youtube', name: 'Опенинги и эндинги (YouTube)', kind: 'random',
    desc: 'Случайный кадр из опенинга или эндинга — серия, минута и секунда не учитываются.' },
];
const SOURCE = Object.fromEntries(SOURCES.map(s => [s.id, s]));
const KIND_BADGE = { time: '⏱ точно по времени', episode: '🖼 кадр серии, без времени', random: '🎲 случайный, без времени' };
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
    reserve: ['anilibria', 'anilibria-mirror'],
    quality: ['480', '720', '1080'].includes(q) ? q : (slowNet() ? '480' : '720'),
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

// Картинка реально открывается (и это не заглушка YouTube 120×90)
function checkImage(url, minWidth = 121) {
  return withTimeout(new Promise((ok, fail) => {
    const img = new Image();
    img.referrerPolicy = 'no-referrer';
    img.onload = () => img.naturalWidth >= minWidth ? ok(url) : fail(miss('картинки нет'));
    img.onerror = () => fail(miss('картинка не открылась'));
    img.src = url;
  }), 25000, 'картинка грузится слишком долго');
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

/* ---------- Получение кадра: по одному обработчику на источник ---------- */
const GETTERS = {
  'anilibria': fromLibria('anilibria.top'),
  'anilibria-mirror': fromLibria('aniliberty.top'),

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

  // --- Картинки без времени (у этих API нет видео серий) ---
  async kitsu(c, ev) {
    ev(20, 'ищу аниме на Kitsu…');
    const H = { headers: { Accept: 'application/vnd.api+json' } };
    const kid = await cached('kitsu:' + c.s.id, 24 * 7, async () => {
      const j = await getJSON(`https://kitsu.app/api/edge/mappings?filter%5BexternalSite%5D=myanimelist%2Fanime&filter%5BexternalId%5D=${c.s.id}&include=item`, H);
      return j.data?.[0]?.relationships?.item?.data?.id || null;
    });
    if (!kid) throw miss('этого аниме нет');
    ev(50, `ищу серию ${c.n}…`);
    const j = await getJSON(`https://kitsu.app/api/edge/anime/${kid}/episodes?filter%5Bnumber%5D=${c.n}&fields%5Bepisodes%5D=number,thumbnail`, H);
    const url = j.data?.[0]?.attributes?.thumbnail?.original;
    if (!url) throw miss(`нет кадра серии ${c.n}`);
    ev(80, 'загружаю кадр…');
    return { frame: await checkImage(url), label: `${c.s.title}, серия ${c.n} (превью Kitsu)` };
  },

  async anilist(c, ev) {
    ev(20, 'ищу аниме на AniList…');
    const eps = await cached('anilist:' + c.s.id, 24, async () => {
      const j = await getJSON('https://graphql.anilist.co', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ query: 'query($id:Int){Media(idMal:$id,type:ANIME){streamingEpisodes{title thumbnail}}}', variables: { id: +c.s.id } }),
      });
      return j.data?.Media?.streamingEpisodes || null;
    });
    if (!eps?.length) throw miss('нет превью серий');
    const ep = eps.find(e => +(/Episode\s+(\d+)/i.exec(e.title)?.[1]) === c.n) || (eps.length >= c.n ? eps[c.n - 1] : null);
    if (!ep?.thumbnail) throw miss(`нет кадра серии ${c.n}`);
    ev(80, 'загружаю кадр…');
    return { frame: await checkImage(ep.thumbnail), label: `${c.s.title}, серия ${c.n} (превью AniList)` };
  },

  async jikan(c, ev) {
    const url = await cached(`jikan:${c.s.id}:${c.n}`, 24 * 7, async () => {
      for (let page = 1; page <= 8; page++) {
        ev(10 + page * 8, `ищу серию ${c.n} на MyAnimeList (стр. ${page})…`);
        const j = await getJSON(`https://api.jikan.moe/v4/anime/${c.s.id}/videos/episodes?page=${page}`);
        const ep = (j.data || []).find(e => e.mal_id === c.n);
        if (ep) return ep.images?.jpg?.image_url || null;
        if (!j.pagination?.has_next_page) return null;
        await new Promise(r => setTimeout(r, 400)); // лимит Jikan — 3 запроса в секунду
      }
      return null;
    });
    if (!url) throw miss(`нет кадра серии ${c.n}`);
    ev(80, 'загружаю кадр…');
    return { frame: await checkImage(url), label: `${c.s.title}, серия ${c.n} (превью MyAnimeList)` };
  },

  async tvmaze(c, ev) {
    if (c.s.kind !== 'tv') throw miss('только для ТВ-сезонов');
    const tvParts = c.seasons.filter(x => x.kind === 'tv');
    const seasonNo = tvParts.findIndex(x => x.id === c.s.id) + 1;
    const base = tvParts[0];
    ev(20, 'ищу сериал на TVmaze…');
    const eps = await cached('tvmaze:' + base.id, 24, async () => {
      for (const q of [base.english, base.name].filter(Boolean)) {
        try {
          const j = await getJSON(`https://api.tvmaze.com/singlesearch/shows?q=${encodeURIComponent(q)}&embed=episodes`);
          const list = j._embedded?.episodes;
          if (list?.length) return list.map(e => [e.season, e.number, e.image?.original || e.image?.medium || null]);
        } catch {}
      }
      return null;
    });
    if (!eps) throw miss('сериал не найден');
    const ep = eps.find(([s, n]) => s === seasonNo && n === c.n);
    if (!ep?.[2]) throw miss(`нет кадра серии ${c.n} сезона ${seasonNo}`);
    ev(80, 'загружаю кадр…');
    return { frame: await checkImage(ep[2]), label: `${c.s.title}, серия ${c.n} (кадр TVmaze)` };
  },

  async shikimori(c, ev) {
    ev(30, 'загружаю скриншоты Shikimori…');
    const data = await shikiQuery('query($ids:String){animes(ids:$ids){screenshots{originalUrl}}}', { ids: c.s.id });
    const shots = data.animes?.[0]?.screenshots || [];
    if (!shots.length) throw miss('у этой части нет скриншотов');
    const url = shots[Math.floor(Math.random() * shots.length)].originalUrl;
    ev(80, 'загружаю кадр…');
    return { frame: await checkImage(url), label: `${c.s.title} (скриншот Shikimori)` };
  },

  async youtube(c, ev) {
    ev(30, 'ищу опенинги и эндинги…');
    const data = await shikiQuery('query($ids:String){animes(ids:$ids){videos{kind name url}}}', { ids: c.s.id });
    const vids = (data.animes?.[0]?.videos || [])
      .filter(v => ['op', 'ed', 'op_ed_clip'].includes(v.kind))
      .map(v => ({ ...v, yt: /(?:youtu\.be\/|[?&]v=|embed\/)([\w-]{11})/.exec(v.url || '')?.[1] }))
      .filter(v => v.yt);
    if (!vids.length) throw miss('нет опенингов на YouTube');
    // YouTube хранит три автокадра ролика: примерно на 25%, 50% и 75%
    const tries = vids.flatMap(v => [1, 2, 3].map(k => ({ v, url: `https://i.ytimg.com/vi/${v.yt}/hq${k}.jpg` })))
      .sort(() => Math.random() - 0.5).slice(0, 4);
    for (const x of tries) {
      try {
        ev(80, 'загружаю кадр…');
        const frame = await checkImage(x.url);
        const what = x.v.kind === 'ed' ? 'эндинг' : 'опенинг';
        return { frame, label: `${c.s.title} (${what}${x.v.name ? ': ' + x.v.name : ''})` };
      } catch {}
    }
    throw miss('кадры опенингов не открылись');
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
    ['Kitsu', () => ping('https://kitsu.app/api/edge/anime?page%5Blimit%5D=1', { headers: { Accept: 'application/vnd.api+json' } })],
    ['AniList', () => ping('https://graphql.anilist.co', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query: '{Media(id:1){id}}' }) })],
    ['MyAnimeList (Jikan)', () => ping('https://api.jikan.moe/v4/anime/1')],
    ['TVmaze', () => ping('https://api.tvmaze.com/shows/1')],
    ['Shikimori (сезоны, серии, скриншоты)', () => shikiQuery('{animes(limit:1){id}}').then(() => 'отвечает')],
    ['YouTube (кадры опенингов)', () => checkImage('https://i.ytimg.com/vi/f-TxAUiwo18/hq1.jpg').then(() => 'картинки открываются')],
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
  btn.disabled = false;
};

fillSourceSelect();
