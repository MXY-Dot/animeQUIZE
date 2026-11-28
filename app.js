// Anime Quiz — 2 игрока: на одном устройстве или по сети (online.js).
// Список аниме: внешний API Shikimori (GraphQL), без ключа, русские названия.
const API = 'https://shikimori.io/api/graphql';
const PAGE_SIZE = 25;
const QUERY = `query ($search: String, $page: PositiveInt, $limit: PositiveInt) {
  animes(search: $search, page: $page, limit: $limit, order: popularity, censored: true) {
    id russian name episodes episodesAired
    poster { previewUrl }
  }
}`;
const MAX_TRIES = 3;
const $ = (s, el = document) => el.querySelector(s);

const state = load() || {
  players: [
    { name: 'Игрок 1', list: [], score: 0 },
    { name: 'Игрок 2', list: [], score: 0 },
  ],
  turn: 0, // кто загадывает
};
let round = null; // { no, anime, frame, tries, source, sent, done, guessing }
let mode = 'local'; // 'local' — одно устройство, 'online' — два устройства (online.js)

// Ключ сменён: id у Shikimori другие, чем у AniList, старые списки не подходят
const STORE = 'animeQuiz-shikimori';
function save() {
  if (mode === 'online') { saveOnline(); netAnnounce(); return; }
  try { localStorage.setItem(STORE, JSON.stringify(state)); } catch {}
}
function load() { try { return JSON.parse(localStorage.getItem(STORE)); } catch { return null; } }

/* ---------- Кнопка «Очистить кэш»: всё, что сайт хранит, + перезагрузка ---------- */
$('#btn-clear').onclick = async () => {
  if (!confirm('Очистить кэш?\n\nУдалятся сохранённые запросы, списки аниме обоих игроков и счёт. Страница перезагрузится.')) return;
  try { localStorage.clear(); } catch {}
  try { sessionStorage.clear(); } catch {}
  try { if (window.caches) for (const k of await caches.keys()) await caches.delete(k); } catch {}
  // Новый адрес — браузер не возьмёт старую страницу из своего кэша
  location.replace(location.pathname + '?fresh=' + Date.now());
};

/* ---------- Сеть: кэш, таймауты, повторы (для медленного интернета) ---------- */
// Кэш в localStorage со сроком жизни — повторно ничего не качаем
function cacheGet(key) {
  try {
    const v = JSON.parse(localStorage.getItem('aq:' + key));
    if (v && v.exp > Date.now()) return v.data;
  } catch {}
  return undefined;
}
function cacheSet(key, data, hours) {
  try { localStorage.setItem('aq:' + key, JSON.stringify({ data, exp: Date.now() + hours * 3600e3 })); } catch {}
}

// fetch с таймаутом и одним повтором; внешний signal отменяет запрос
async function getJSON(url, opts = {}, { timeout = 25000, retries = 1 } = {}) {
  for (let attempt = 0; ; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort('timeout'), timeout);
    const outer = opts.signal;
    const onOuter = () => ctrl.abort('cancel');
    outer?.addEventListener('abort', onOuter);
    try {
      const res = await fetch(url, { ...opts, signal: ctrl.signal });
      if (res.status === 429 || res.status >= 500) throw new Error('HTTP ' + res.status);
      if (!res.ok) throw Object.assign(new Error('HTTP ' + res.status), { fatal: true });
      return await res.json();
    } catch (err) {
      if (outer?.aborted) throw Object.assign(new Error('отменено'), { name: 'AbortError' });
      if (err.fatal || attempt >= retries) {
        throw ctrl.signal.aborted ? new Error('сервер долго не отвечает') : err;
      }
      await new Promise(r => setTimeout(r, 1500 * (attempt + 1)));
    } finally {
      clearTimeout(timer);
      outer?.removeEventListener('abort', onOuter);
    }
  }
}

// Медленное соединение по данным браузера (Chrome/Android; в других — undefined)
const slowNet = () => {
  const c = navigator.connection;
  return !!c && (c.saveData || /(^|-)2g|3g/.test(c.effectiveType || '') || (c.downlink && c.downlink < 2));
};

function show(id) {
  document.querySelectorAll('.screen').forEach(s => s.classList.add('hidden'));
  $('#' + id).classList.remove('hidden');
  renderScore();
}
function renderScore() {
  const [a, b] = state.players;
  $('#scoreboard').textContent = `${a.name} ${a.score} : ${b.score} ${b.name}`;
}
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const toAnime = a => ({
  id: String(a.id),
  title: a.russian || a.name,
  name: a.name, // оригинальное название — показываем мелко
  img: a.poster?.previewUrl || '',
  episodes: a.episodes || a.episodesAired || null,
});

/* ---------- Экран настройки ---------- */
document.querySelectorAll('.player-card').forEach(card => {
  const p = state.players[card.dataset.player];
  const nameInput = $('.name', card);
  nameInput.value = p.name;
  nameInput.oninput = () => { p.name = nameInput.value || nameInput.placeholder; save(); renderScore(); };

  // Состояние списка с пагинацией для этой карточки
  const box = $('.results', card);
  const sentinel = document.createElement('div');
  sentinel.className = 'sentinel';
  const list = { card, p, box, sentinel, q: '', page: 0, loading: false, done: false, gen: 0 };

  // Observer: когда низ списка виден — грузим следующую страницу
  new IntersectionObserver(entries => {
    if (entries[0].isIntersecting) loadMore(list);
  }, { root: box, rootMargin: '200px' }).observe(sentinel);

  let timer;
  $('.search', card).oninput = e => {
    clearTimeout(timer);
    timer = setTimeout(() => resetSearch(list, e.target.value.trim()), 450); // не спамим API
  };
  resetSearch(list, ''); // по умолчанию — самые популярные
  renderMyList(card, p);
});

// Страницы Shikimori: общий кэш на обе карточки (одинаковые запросы не дублируются),
// популярное хранится в localStorage сутки — при следующем запуске список появляется сразу.
const pageCache = new Map(); // "q|page" -> Promise<items>
function fetchPage(q, page, signal) {
  const key = q + '|' + page;
  if (pageCache.has(key)) return pageCache.get(key);
  const stored = !q && cacheGet('top:' + page);
  if (stored) return Promise.resolve(stored);
  const variables = { page, limit: PAGE_SIZE };
  if (q) variables.search = q;
  const p = getJSON(API, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ query: QUERY, variables }),
    signal: q ? signal : undefined, // популярное нужно обеим карточкам — его не отменяем
  }).then(json => {
    if (json.errors) throw new Error(json.errors[0].message);
    const items = json.data.animes.map(toAnime);
    if (!q) cacheSet('top:' + page, items, 24);
    return items;
  });
  // Популярное делим сразу (обе карточки грузят его при старте), поиск — только готовый:
  // иначе отмена поиска в одной карточке оборвала бы его и в другой
  if (q) p.then(() => pageCache.set(key, p), () => {});
  else { pageCache.set(key, p); p.catch(() => pageCache.delete(key)); }
  return p;
}

function resetSearch(list, q) {
  list.ctrl?.abort(); // отменяем запрос прошлого поиска — не тратим трафик
  list.ctrl = new AbortController();
  Object.assign(list, { q: q.length >= 2 ? q : '', page: 0, loading: false, done: false });
  list.gen++; // ответы старого поиска игнорируем
  list.box.innerHTML = '';
  list.box.scrollTop = 0;
  list.box.appendChild(list.sentinel);
  loadMore(list);
}

async function loadMore(list) {
  if (list.loading || list.done) return;
  list.loading = true;
  const gen = list.gen;
  const { box, sentinel, p, card } = list;
  sentinel.textContent = 'Загрузка…';
  try {
    const items = await fetchPage(list.q, list.page + 1, list.ctrl.signal);
    if (gen !== list.gen) return;

    list.page++;
    items.forEach(a => {
      const row = document.createElement('label');
      row.className = 'row';
      row.dataset.id = a.id;
      const checked = p.list.some(x => x.id === a.id) ? 'checked' : '';
      row.innerHTML = `<input type="checkbox" ${checked}><img src="${esc(a.img)}" loading="lazy" decoding="async">
        <span>${esc(a.title)}<small>${esc(a.name || '')}</small></span>`;
      $('input', row).onchange = e => {
        if (e.target.checked) p.list.push(a);
        else p.list = p.list.filter(x => x.id !== a.id);
        save(); renderMyList(card, p);
      };
      box.insertBefore(row, sentinel);
    });

    if (items.length < PAGE_SIZE) {
      list.done = true;
      sentinel.textContent = list.page === 1 && !items.length ? 'Ничего не найдено' : 'Это всё';
    } else {
      sentinel.textContent = '';
    }
  } catch (err) {
    if (gen !== list.gen || err.name === 'AbortError') return;
    sentinel.innerHTML = `Ошибка API: ${esc(err.message)} <button>Повторить</button>`;
    $('button', sentinel).onclick = () => loadMore(list);
  } finally {
    if (gen === list.gen) list.loading = false;
  }
  // Если страница не заполнила окно — observer не сработает повторно, догружаем сами
  if (gen === list.gen && !list.done && !list.loading && box.scrollHeight <= box.clientHeight + 200
      && !sentinel.querySelector('button')) loadMore(list);
}

function renderMyList(card, p) {
  $('.count', card).textContent = p.list.length;
  const box = $('.mylist', card);
  box.innerHTML = '';
  p.list.forEach(a => {
    const chip = document.createElement('span');
    chip.className = 'chip';
    chip.innerHTML = `${esc(a.title)}<b title="убрать">×</b>`;
    $('b', chip).onclick = () => {
      p.list = p.list.filter(x => x.id !== a.id);
      save(); renderMyList(card, p);
      card.querySelectorAll('.results .row').forEach(r => {
        if (r.dataset.id === a.id) $('input', r).checked = false;
      });
    };
    box.appendChild(chip);
  });
}

$('#btn-start').onclick = () => {
  if (mode === 'online') {
    const me = state.players[net.me], peer = state.players[1 - net.me];
    if (me.list.length < 2) return alert('Отметьте хотя бы 2 аниме.');
    if (!net.peer || !peerOnline()) return alert('Соперник ещё не подключился. Отправьте ему ссылку или код комнаты.');
    if (peer.list.length < 2) return alert(peer.name + ' ещё не отметил(а) хотя бы 2 аниме.');
    netSend({ type: 'start', turn: state.turn, roundNo: state.roundNo });
    return startPick();
  }
  if (state.players.some(p => p.list.length < 2)) return alert('Каждый игрок должен отметить хотя бы 2 аниме.');
  startPick();
};

// Обновить карточку игрока после смены состояния (вход/выход из сетевой игры)
function refreshCard(card) {
  const p = state.players[card.dataset.player];
  $('.name', card).value = p.name;
  renderMyList(card, p);
  card.querySelectorAll('.results .row').forEach(r => {
    $('input', r).checked = p.list.some(x => x.id === r.dataset.id);
  });
}
$('#btn-setup').onclick = () => show('screen-setup');

/* ---------- Загадывание ---------- */
const chooser = () => state.players[state.turn];
const guesser = () => state.players[1 - state.turn];

// Главный источник — Shikimori: сезоны (хронология франшизы), число серий, длительность.
// Видео серий у Shikimori нет (только скриншоты без привязки ко времени и трейлеры на YouTube),
// поэтому кадр по точному времени снимается из видео AniLibria — это резервный источник,
// к нему обращаемся только для самого кадра.
const LIBRIA = 'https://anilibria.top/api/v1';
let pick = null; // { seasons, season } для текущего выбора

// Просим у AniLibria только нужные поля — ответы в десятки раз меньше
const REL_FIELDS = 'id,episodes.ordinal,episodes.duration,episodes.opening,episodes.ending,episodes.hls_480,episodes.hls_720,episodes.hls_1080';
const SEARCH_FIELDS = 'id,shikimori.id';
const KIND_RU = { tv: 'ТВ', movie: 'фильм', ova: 'OVA', ona: 'ONA', special: 'спешл', tv_special: 'ТВ-спешл' };
const SEASON_FIELDS = 'id name russian kind episodes episodesAired duration airedOn { date }';
const CHRONO_Q = `query ($ids: String) { animes(ids: $ids) {
  ${SEASON_FIELDS} chronology { ${SEASON_FIELDS} }
} }`;

const shikiQuery = (query, variables) => getJSON(API, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
  body: JSON.stringify({ query, variables }),
}).then(j => { if (j.errors) throw new Error(j.errors[0].message); return j.data; });

function startPick() {
  round = { anime: null, tries: MAX_TRIES, no: state.roundNo || 0 };
  pick = null;
  if (mode === 'online' && !isChooser()) {
    return showWait(chooser().name + ' загадывает кадр…', 'Кадр появится здесь автоматически.');
  }
  $('#pick-title').textContent = `${chooser().name} загадывает кадр для ${guesser().name}`;
  resetPreview();
  $('#src-status').textContent = 'Выберите аниме слева.';
  $('#pick-form').classList.add('hidden');
  $('#shiki-form').classList.add('hidden');
  renderPosters($('#pick-list'), guesser().list, (a, el) => {
    $('#pick-list').querySelectorAll('.poster').forEach(x => x.classList.remove('selected'));
    el.classList.add('selected');
    selectAnime(a);
  });
  if (mode === 'online') return show('screen-pick'); // своё устройство — передавать не нужно
  show('screen-handoff');
  $('#handoff-text').textContent = `Передайте устройство: ${chooser().name} загадывает`;
  $('#btn-ready').onclick = () => show('screen-pick');
}

function resetPreview() {
  $('#preview').classList.add('hidden');
  $('#btn-send').classList.add('hidden');
  $('#grab-status').textContent = '';
}

function renderPosters(box, list, onClick) {
  box.innerHTML = '';
  list.forEach(a => {
    const el = document.createElement('div');
    el.className = 'poster';
    el.dataset.id = a.id;
    el.innerHTML = `<img src="${esc(a.img)}" loading="lazy" decoding="async"><span>${esc(a.title)}</span>`;
    el.onclick = () => onClick(a, el);
    box.appendChild(el);
  });
}

// Сезоны из Shikimori: хронология франшизы по дате выхода (кэш на неделю)
async function loadSeasons(a) {
  const key = 'chrono:' + a.id;
  const cached = cacheGet(key);
  if (cached) return cached;
  const data = await shikiQuery(CHRONO_Q, { ids: a.id });
  const me = data.animes?.[0];
  if (!me) throw new Error('аниме не найдено');
  const seen = new Set();
  const seasons = [me, ...(me.chronology || [])]
    .filter(x => !seen.has(x.id) && seen.add(x.id))
    .filter(x => KIND_RU[x.kind])                      // без клипов, PV и рекламы
    .filter(x => (x.episodes || x.episodesAired) > 0)  // без анонсов, где ещё нет серий
    .filter(x => !x.airedOn?.date || x.airedOn.date <= new Date().toISOString().slice(0, 10)) // и не вышедших
    .sort((x, y) => (x.airedOn?.date || '9999').localeCompare(y.airedOn?.date || '9999'))
    .map(x => ({
      id: String(x.id), name: x.name, title: x.russian || x.name, kind: x.kind,
      // у онгоинга — сколько уже вышло
      episodes: x.episodesAired && (!x.episodes || x.episodesAired < x.episodes) ? x.episodesAired : x.episodes,
      duration: x.duration || 24, year: x.airedOn?.date?.slice(0, 4),
    }));
  cacheSet(key, seasons, 24 * 7);
  return seasons;
}

async function selectAnime(a) {
  round.anime = a;
  pick = null;
  resetPreview();
  $('#pick-form').classList.add('hidden');
  $('#shiki-form').classList.add('hidden');
  $('#src-status').textContent = 'Загружаю сезоны с Shikimori…';
  try {
    const seasons = await loadSeasons(a);
    if (round.anime !== a) return; // успели выбрать другое
    if (!seasons.length) {
      $('#src-status').textContent = 'У этого аниме на Shikimori ещё нет вышедших серий.';
      return;
    }
    pick = { seasons };
    $('#f-season').innerHTML = seasons.map((s, i) =>
      `<option value="${i}" ${s.id === a.id ? 'selected' : ''}>${i + 1}. ${esc(s.title)} (${KIND_RU[s.kind]}${s.year ? ', ' + s.year : ''})</option>`).join('');
    $('#src-status').textContent = `Shikimori: частей во франшизе — ${seasons.length}.`;
    $('#pick-form').classList.remove('hidden');
    warmGrabber(); // пока игрок выбирает серию — заранее грузим плеер
    onSeason();
  } catch (err) {
    $('#src-status').textContent = 'Ошибка Shikimori: ' + err.message;
  }
}

function onSeason() {
  const s = pick.seasons[+$('#f-season').value];
  pick.season = s;
  $('#f-episode').innerHTML = Array.from({ length: s.episodes },
    (_, i) => `<option value="${i + 1}">${i + 1}</option>`).join('');
  onEpisode();
  $('#shiki-form').classList.add('hidden');
  findOnLibria(s).catch(() => {}); // заранее ищем видео этой части в резерве (~40 байт)
}

function onEpisode() {
  const s = pick.season;
  $('#ep-info').textContent = `Серий: ${s.episodes}, длительность серии ≈ ${s.duration} мин (Shikimori)`;
}

$('#f-season').onchange = onSeason;
$('#f-episode').onchange = onEpisode;

// Случайное время: примерно мимо опенинга и эндинга (точных меток у Shikimori нет)
$('#btn-random-time').onclick = () => {
  const s = pick?.season;
  if (!s) return;
  const total = s.duration * 60;
  const [from, to] = total > 600 ? [100, total - 150] : [5, Math.max(6, total - 5)];
  const t = Math.floor(from + Math.random() * (to - from));
  $('#f-min').value = Math.floor(t / 60);
  $('#f-sec').value = t % 60;
};

// Резерв: находим часть на AniLibria по id Shikimori (кэш: неделя, «нет» — сутки)
async function findOnLibria(s) {
  const key = 'lib2:' + s.id;
  const cached = cacheGet(key);
  if (cached !== undefined) return cached;
  let id = null;
  for (const q of [s.name, s.title].filter(Boolean)) {
    const found = await getJSON(`${LIBRIA}/app/search/releases?query=${encodeURIComponent(q)}&include=${SEARCH_FIELDS}`);
    const hit = found.find(r => String(r.shikimori?.id) === s.id);
    if (hit) { id = hit.id; break; }
  }
  cacheSet(key, id, id ? 24 * 7 : 24);
  return id;
}

// Серия n в релизе AniLibria (список серий кэшируется на 6 часов)
async function libriaEpisode(releaseId, n) {
  let rel = cacheGet('rel:' + releaseId);
  if (!rel?.episodes?.[0] || !('ordinal' in rel.episodes[0])) {
    rel = await getJSON(`${LIBRIA}/anime/releases/${releaseId}?include=${REL_FIELDS}`);
    cacheSet('rel:' + releaseId, rel, 6);
  }
  const eps = (rel.episodes || []).filter(e => e.hls_480 || e.hls_720 || e.hls_1080)
    .sort((x, y) => x.ordinal - y.ordinal);
  // обычно ordinal = номер серии; если нумерация сквозная — берём по порядку
  return eps.find(e => e.ordinal === n) || eps[n - 1] || null;
}

function offerScreenshot(msg) {
  $('#grab-status').textContent = msg;
  $('#shiki-form').classList.remove('hidden');
}

$('#btn-grab').onclick = async () => {
  const status = $('#grab-status');
  const s = pick?.season;
  if (!s) return status.textContent = 'Сначала выберите аниме.';
  const n = +$('#f-episode').value || 1;
  const min = +$('#f-min').value || 0;
  const sec = +$('#f-sec').value || 0;
  const t = min * 60 + sec;
  if (t > s.duration * 60 + 60) return status.textContent = `По Shikimori серия длится около ${s.duration} мин.`;

  const btn = $('#btn-grab');
  btn.disabled = true;
  btn.textContent = '⏳ Беру кадр…';
  $('#shiki-form').classList.add('hidden');
  resetPreview();
  progress.show();
  progress.set(3, 'Ищу видео этой серии (резерв: AniLibria)…');
  const errors = [];
  try {
    const releaseId = await findOnLibria(s);
    if (!releaseId) return offerScreenshot(`Видео «${s.title}» нет в резервном источнике AniLibria — можно взять скриншот из Shikimori.`);
    const e = await libriaEpisode(releaseId, n);
    if (!e) return offerScreenshot(`Серии ${n} «${s.title}» нет на AniLibria — можно взять скриншот из Shikimori.`);
    if (t >= e.duration) return status.textContent = `Серия ${n} длится ${fmt(e.duration)} — выберите время меньше.`;

    // Если качество не грузится (сервер AniLibria отдаёт куски с разных узлов,
    // какой-то может быть недоступен из мобильной сети) — пробуем следующее
    const sources = qualityOrder(e);
    for (const [i, src] of sources.entries()) {
      const prefix = i ? `${errors.at(-1).label} не загрузилось, пробую ${src.label}. ` : '';
      progress.set(5, prefix + `${src.label}: загружаю плеер…`);
      try {
        const frame = await grabFrame(src.url, t, ev => {
          if (ev.stage) progress.set(ev.pct, prefix + `${src.label}: ${ev.stage}`);
        });
        Object.assign(round, {
          frame, min, sec,
          source: `${s.title}, серия ${n}, ${min}:${String(sec).padStart(2, '0')}`,
        });
        progress.set(100, 'Готово');
        $('#preview').src = frame;
        $('#preview').classList.remove('hidden');
        $('#btn-send').classList.remove('hidden');
        status.textContent = `Кадр на ${fmt(t)} готов (${src.label}). Не нравится — поменяйте время и возьмите снова.`;
        return;
      } catch (err) {
        errors.push({ label: src.label, msg: err.message });
        if (err.message.includes('чёрным')) break; // другое качество не поможет
      }
    }
    offerScreenshot('Не удалось взять кадр: ' + errors.map(x => `${x.label} — ${x.msg}`).join('; ') +
      '. Попробуйте ещё раз, другое время, или возьмите скриншот из Shikimori.');
  } catch (err) {
    offerScreenshot('Резервный источник AniLibria недоступен: ' + err.message + '. Можно взять скриншот из Shikimori.');
  } finally {
    progress.hide();
    btn.disabled = false;
    btn.textContent = '📸 Взять кадр';
  }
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

// Качество: 480p ≈ 0.9 МБ на кадр, 720p ≈ 1.5 МБ, 1080p ≈ 3 МБ.
// По умолчанию — 480p на медленном соединении, иначе 720p; выбор запоминается.
const QUALITIES = ['480', '720', '1080'];
(() => {
  const sel = $('#f-quality');
  let q = null;
  try { q = localStorage.getItem('aq:quality'); } catch {}
  sel.value = QUALITIES.includes(q) ? q : (slowNet() ? '480' : '720');
  sel.onchange = () => { try { localStorage.setItem('aq:quality', sel.value); } catch {} };
})();

// Порядок попыток: выбранное качество, затем более лёгкие, затем более тяжёлые
function qualityOrder(e) {
  const want = QUALITIES.indexOf($('#f-quality').value);
  return [...QUALITIES.slice(0, want + 1).reverse(), ...QUALITIES.slice(want + 1)]
    .filter(q => e['hls_' + q])
    .map(q => ({ url: e['hls_' + q], label: q + 'p' }));
}

// Кадр снимается в изолированном iframe (grabber.html, origin "null"):
// видеосервер AniLibria делает редирект, и CORS проходит только для origin "null".
// Iframe один на всю игру: hls.js скачивается один раз и грузится заранее.
let grabber = null; // { frame, ready: Promise }
let grabberSeq = 0;

function warmGrabber() {
  if (grabber) return grabber;
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.setAttribute('allow', 'autoplay');
  // Не display:none — иначе мобильные браузеры не выводят видео и кадр чёрный.
  frame.className = 'grabber';
  frame.src = 'grabber.html?v=6';
  const ready = new Promise(ok => {
    const onMsg = e => {
      if (e.source === frame.contentWindow && e.data?.ready) { removeEventListener('message', onMsg); ok(); }
    };
    addEventListener('message', onMsg);
  });
  document.body.appendChild(frame);
  return (grabber = { frame, ready });
}

function killGrabber() {
  grabber?.frame.remove();
  grabber = null;
}

// onEvent({ stage, pct }) — этапы и процент для полосы загрузки
async function grabFrame(src, t, onEvent) {
  const g = warmGrabber();
  try {
    await withTimeout(g.ready, 60000, 'плеер не загрузился — проверьте интернет');
  } catch (err) {
    killGrabber(); // при следующей попытке iframe создастся заново
    throw err;
  }
  const id = ++grabberSeq;
  let onMsg;
  const job = new Promise((ok, fail) => {
    onMsg = e => {
      if (e.source !== g.frame.contentWindow || e.data?.id !== id) return;
      if (e.data.stage) return onEvent(e.data);
      e.data.error ? fail(new Error(e.data.error)) : ok(e.data.frame);
    };
    addEventListener('message', onMsg);
  });
  g.frame.contentWindow.postMessage({ id, src, t }, '*');
  try {
    // на медленном интернете кусок видео может качаться долго
    return await withTimeout(job, 180000, 'слишком долго — попробуйте 480p или другое время');
  } catch (err) {
    killGrabber(); // прерываем зависшую загрузку
    throw err;
  } finally {
    removeEventListener('message', onMsg);
  }
}

const withTimeout = (p, ms, msg) => {
  let timer;
  return Promise.race([p, new Promise((_, fail) => { timer = setTimeout(() => fail(new Error(msg)), ms); })])
    .finally(() => clearTimeout(timer));
};
const fmt = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

// Запасной вариант: случайный скриншот из Shikimori
$('#btn-shot').onclick = async () => {
  const status = $('#grab-status');
  status.textContent = 'Загружаю скриншоты…';
  try {
    const sid = pick?.season?.id || round.anime.id;
    const q = `{ animes(ids: "${sid}") { screenshots { originalUrl } } }`;
    const json = await getJSON(API, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query: q }),
    });
    const shots = json.data?.animes?.[0]?.screenshots || [];
    if (!shots.length) return status.textContent = 'У этой части нет скриншотов на Shikimori — выберите другую часть или аниме.';
    const url = shots[Math.floor(Math.random() * shots.length)].originalUrl;
    Object.assign(round, { frame: url, source: `скриншот Shikimori${pick?.season ? ': ' + pick.season.title : ''}` });
    $('#preview').src = url;
    $('#preview').classList.remove('hidden');
    $('#btn-send').classList.remove('hidden');
    status.textContent = `Скриншотов: ${shots.length}. Нажмите ещё раз для другого.`;
  } catch (err) {
    status.textContent = 'Ошибка Shikimori: ' + err.message;
  }
};

$('#btn-send').onclick = () => {
  if (mode === 'online') {
    round.sent = true;
    netSend(roundMsg());
    return showWait('Кадр отправлен. ' + guesser().name + ' угадывает…', 'Осталось попыток: ' + round.tries, round.frame);
  }
  show('screen-handoff');
  $('#handoff-text').textContent = `Передайте устройство: ${guesser().name} угадывает`;
  $('#btn-ready').onclick = startGuess;
};

/* ---------- Угадывание ---------- */
function startGuess() {
  $('#guess-title').textContent = guesser().name + ', угадай аниме!';
  $('#guess-frame').src = round.frame;
  $('#tries').textContent = round.tries;
  $('#guess-list').classList.remove('waiting');
  // Варианты — список угадывающего (загаданное аниме точно там есть)
  const options = [...guesser().list].sort(() => Math.random() - 0.5);
  renderPosters($('#guess-list'), options, (a, el) => {
    if (el.classList.contains('wrong')) return;
    if (mode === 'online') {
      // проверяет устройство соперника — правильного ответа у нас нет
      if ($('#guess-list').classList.contains('waiting')) return;
      $('#guess-list').classList.add('waiting');
      netSend({ type: 'guess', no: round.no, id: a.id });
      return;
    }
    const v = judge(a.id);
    if (v.correct) return finish(true);
    el.classList.add('wrong');
    $('#tries').textContent = round.tries;
    if (v.done) finish(false);
  });
  show('screen-guess');
}

// Проверка попытки (у загадывающего): верно ли и кончились ли попытки
function judge(id) {
  if (id === round.anime.id) return { correct: true, done: true };
  round.tries--;
  return { correct: false, done: round.tries <= 0 };
}

function finish(win) {
  // Угадал — очки угадывающему (больше за меньшее число попыток); нет — загадывающему
  const pts = win ? round.tries : 1;
  (win ? guesser() : chooser()).score += pts;
  const text = win ? '✅ ' + guesser().name + ' угадал(а)! +' + pts : '❌ Не угадано. +1 для ' + chooser().name;
  const res = { text, title: round.anime.title, source: round.source };
  round.done = true;
  state.turn = 1 - state.turn; // меняемся ролями
  state.roundNo = (state.roundNo || 0) + 1;
  save();
  showResult(res.text, res.title, res.source, round.frame);
  return res;
}

function showResult(text, title, source, frame) {
  $('#result-text').textContent = text;
  $('#result-frame').src = frame;
  $('#result-info').innerHTML = '<b>' + esc(title) + '</b><br><span class="hint">' + esc(source) + '</span>';
  show('screen-result');
}

$('#btn-next').onclick = () => {
  if (mode === 'online') netSend({ type: 'next', roundNo: state.roundNo });
  startPick();
};

show('screen-mode');
