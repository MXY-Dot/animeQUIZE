// Anime Quiz — 2 игрока на одном устройстве.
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
let round = null; // { anime, season, episode, min, sec, frame, tries }

// Ключ сменён: id у Shikimori другие, чем у AniList, старые списки не подходят
const STORE = 'animeQuiz-shikimori';
function save() { try { localStorage.setItem(STORE, JSON.stringify(state)); } catch {} }
function load() { try { return JSON.parse(localStorage.getItem(STORE)); } catch { return null; } }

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

function resetSearch(list, q) {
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
    const variables = { page: list.page + 1, limit: PAGE_SIZE };
    if (list.q) variables.search = list.q;
    const res = await fetch(API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ query: QUERY, variables }),
    });
    if (gen !== list.gen) return;
    if (!res.ok) throw new Error(res.status === 429 ? 'Слишком много запросов, подождите' : 'HTTP ' + res.status);
    const json = await res.json();
    if (json.errors) throw new Error(json.errors[0].message);
    const items = json.data.animes.map(toAnime);
    if (gen !== list.gen) return;

    list.page++;
    items.forEach(a => {
      const row = document.createElement('label');
      row.className = 'row';
      row.dataset.id = a.id;
      const checked = p.list.some(x => x.id === a.id) ? 'checked' : '';
      row.innerHTML = `<input type="checkbox" ${checked}><img src="${esc(a.img)}" loading="lazy">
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
    if (gen !== list.gen) return;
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
  if (state.players.some(p => p.list.length < 2)) return alert('Каждый игрок должен отметить хотя бы 2 аниме.');
  startPick();
};
$('#btn-setup').onclick = () => show('screen-setup');

/* ---------- Загадывание ---------- */
const chooser = () => state.players[state.turn];
const guesser = () => state.players[1 - state.turn];

// Видео серий: API AniLibria (HLS-потоки с открытым CORS — кадр можно снять в canvas)
const LIBRIA = 'https://anilibria.top/api/v1';
const libriaCache = {}; // shikimoriId -> { seasons: [{id, label}] } | null
let pick = null;        // { seasons, release, episode } для текущего выбора
let hls = null;

const getJSON = async (url, opts) => {
  const res = await fetch(url, opts);
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res.json();
};

function startPick() {
  round = { anime: null, tries: MAX_TRIES };
  pick = null;
  $('#pick-title').textContent = `${chooser().name} загадывает кадр для ${guesser().name}`;
  resetPreview();
  $('#src-status').textContent = 'Выберите аниме слева.';
  $('#libria-form').classList.add('hidden');
  $('#shiki-form').classList.add('hidden');
  renderPosters($('#pick-list'), guesser().list, (a, el) => {
    $('#pick-list').querySelectorAll('.poster').forEach(x => x.classList.remove('selected'));
    el.classList.add('selected');
    selectAnime(a);
  });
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
    el.innerHTML = `<img src="${esc(a.img)}" loading="lazy"><span>${esc(a.title)}</span>`;
    el.onclick = () => onClick(a, el);
    box.appendChild(el);
  });
}

// Находим аниме на AniLibria по id Shikimori и собираем сезоны франшизы
async function findOnLibria(a) {
  if (a.id in libriaCache) return libriaCache[a.id];
  let release = null;
  for (const q of [a.name, a.title].filter(Boolean)) {
    const found = await getJSON(`${LIBRIA}/app/search/releases?query=${encodeURIComponent(q)}`);
    release = found.find(r => String(r.shikimori?.id) === a.id);
    if (release) break;
  }
  if (!release) return (libriaCache[a.id] = null);

  const label = r => `${r.name.main} (${r.type?.description || ''}${r.year ? ', ' + r.year : ''})`;
  let seasons = [{ id: release.id, label: label(release) }];
  try {
    const fr = await getJSON(`${LIBRIA}/anime/franchises/release/${release.id}`);
    const list = fr[0]?.franchise_releases;
    if (list?.length) {
      seasons = list.sort((x, y) => x.sort_order - y.sort_order)
        .map(x => ({ id: x.release_id, label: label(x.release) }));
    }
  } catch { /* без франшизы — один сезон */ }
  return (libriaCache[a.id] = { seasons, startId: release.id });
}

async function selectAnime(a) {
  round.anime = a;
  pick = null;
  resetPreview();
  $('#libria-form').classList.add('hidden');
  $('#shiki-form').classList.add('hidden');
  $('#src-status').textContent = 'Ищу видео на AniLibria…';
  try {
    const lib = await findOnLibria(a);
    if (round.anime !== a) return; // успели выбрать другое
    if (!lib) {
      $('#src-status').textContent = 'Этого аниме нет на AniLibria — можно взять случайный кадр из Shikimori.';
      $('#shiki-form').classList.remove('hidden');
      return;
    }
    pick = { seasons: lib.seasons };
    const sel = $('#f-season');
    sel.innerHTML = lib.seasons.map((s, i) =>
      `<option value="${s.id}" ${s.id === lib.startId ? 'selected' : ''}>${i + 1}. ${esc(s.label)}</option>`).join('');
    $('#src-status').textContent = `Найдено на AniLibria: частей во франшизе — ${lib.seasons.length}.`;
    $('#libria-form').classList.remove('hidden');
    await loadSeason();
  } catch (err) {
    $('#src-status').textContent = 'Ошибка AniLibria: ' + err.message;
    $('#shiki-form').classList.remove('hidden');
  }
}

async function loadSeason() {
  const id = +$('#f-season').value;
  const epSel = $('#f-episode');
  epSel.innerHTML = '<option>загрузка…</option>';
  try {
    const rel = await getJSON(`${LIBRIA}/anime/releases/${id}`);
    if (+$('#f-season').value !== id) return;
    const eps = (rel.episodes || []).filter(e => e.hls_720 || e.hls_1080 || e.hls_480)
      .sort((x, y) => x.ordinal - y.ordinal);
    pick.release = rel;
    pick.episodes = eps;
    if (!eps.length) {
      epSel.innerHTML = '';
      $('#ep-info').textContent = 'В этой части нет доступных серий — выберите другую.';
      return;
    }
    epSel.innerHTML = eps.map((e, i) => `<option value="${i}">${e.ordinal}${e.name ? ' — ' + esc(e.name) : ''}</option>`).join('');
    onEpisode();
  } catch (err) {
    epSel.innerHTML = '';
    $('#ep-info').textContent = 'Не удалось загрузить серии: ' + err.message;
  }
}

function onEpisode() {
  const e = pick.episodes[+$('#f-episode').value];
  pick.episode = e;
  const op = e.opening?.start != null && e.opening?.stop ? `, опенинг ${fmt(e.opening.start)}–${fmt(e.opening.stop)}` : '';
  $('#ep-info').textContent = `Длительность ${fmt(e.duration)}${op}`;
}

$('#f-season').onchange = loadSeason;
$('#f-episode').onchange = onEpisode;

// Случайное время, мимо опенинга и эндинга
$('#btn-random-time').onclick = () => {
  const e = pick?.episode;
  if (!e) return;
  const from = Math.max(e.opening?.stop || 0, 30);
  const to = Math.min(e.ending?.start || e.duration, e.duration) - 30;
  const t = Math.floor(from + Math.random() * Math.max(1, to - from));
  $('#f-min').value = Math.floor(t / 60);
  $('#f-sec').value = t % 60;
};

$('#btn-grab').onclick = async () => {
  const status = $('#grab-status');
  const e = pick?.episode;
  if (!e) return status.textContent = 'Сначала выберите аниме и серию.';
  const min = +$('#f-min').value || 0;
  const sec = +$('#f-sec').value || 0;
  const t = min * 60 + sec;
  if (t >= e.duration) return status.textContent = `Серия длится только ${fmt(e.duration)}.`;

  const btn = $('#btn-grab');
  btn.disabled = true;
  status.textContent = 'Загружаю кадр из видео…';
  try {
    const frame = await grabFrame(e.hls_720 || e.hls_1080 || e.hls_480, t);
    const seasonIdx = $('#f-season').selectedIndex;
    Object.assign(round, {
      frame, min, sec,
      source: `${pick.seasons[seasonIdx].label}, серия ${e.ordinal}, ${min}:${String(sec).padStart(2, '0')}`,
    });
    $('#preview').src = frame;
    $('#preview').classList.remove('hidden');
    $('#btn-send').classList.remove('hidden');
    status.textContent = `Кадр на ${fmt(t)} готов. Не нравится — поменяйте время и возьмите снова.`;
  } catch (err) {
    status.textContent = 'Не удалось взять кадр: ' + err.message;
  } finally {
    btn.disabled = false;
  }
};

// Загружаем HLS-поток с нужной позиции, перематываем и рисуем кадр в canvas
function grabFrame(src, t) {
  const video = $('#video');
  if (hls) { hls.destroy(); hls = null; }
  return withTimeout(new Promise((ok, fail) => {
    const capture = () => {
      // ждём, пока кадр после перемотки декодирован
      const draw = () => {
        try {
          const c = document.createElement('canvas');
          c.width = video.videoWidth; c.height = video.videoHeight;
          c.getContext('2d').drawImage(video, 0, 0);
          ok(c.toDataURL('image/jpeg', 0.88));
        } catch (err) { fail(err); }
      };
      if (video.requestVideoFrameCallback && video.readyState < 2) video.requestVideoFrameCallback(draw);
      else if (video.readyState >= 2) draw();
      else video.addEventListener('loadeddata', draw, { once: true });
    };
    const seek = () => {
      video.addEventListener('seeked', capture, { once: true });
      video.currentTime = t;
    };

    if (window.Hls?.isSupported()) {
      hls = new Hls({ startPosition: t, maxBufferLength: 4, maxMaxBufferLength: 8 });
      hls.on(Hls.Events.ERROR, (_, d) => { if (d.fatal) fail(new Error('видео не загружается (' + d.details + ')')); });
      video.addEventListener('loadedmetadata', seek, { once: true });
      hls.loadSource(src);
      hls.attachMedia(video);
    } else if (video.canPlayType('application/vnd.apple.mpegurl')) { // Safari
      video.crossOrigin = 'anonymous';
      video.addEventListener('loadedmetadata', seek, { once: true });
      video.addEventListener('error', () => fail(new Error('видео не загружается')), { once: true });
      video.src = src;
    } else {
      fail(new Error('браузер не поддерживает HLS'));
    }
  }), 30000);
}

const withTimeout = (p, ms) => Promise.race([p,
  new Promise((_, fail) => setTimeout(() => fail(new Error('слишком долго, попробуйте ещё раз')), ms))]);
const fmt = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

// Запасной вариант: случайный скриншот из Shikimori
$('#btn-shot').onclick = async () => {
  const status = $('#grab-status');
  status.textContent = 'Загружаю скриншоты…';
  try {
    const q = `{ animes(ids: "${round.anime.id}") { screenshots { originalUrl } } }`;
    const json = await getJSON(API, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query: q }),
    });
    const shots = json.data?.animes?.[0]?.screenshots || [];
    if (!shots.length) return status.textContent = 'У этого аниме нет скриншотов — выберите другое.';
    const url = shots[Math.floor(Math.random() * shots.length)].originalUrl;
    Object.assign(round, { frame: url, source: 'случайный скриншот Shikimori' });
    $('#preview').src = url;
    $('#preview').classList.remove('hidden');
    $('#btn-send').classList.remove('hidden');
    status.textContent = `Скриншотов: ${shots.length}. Нажмите ещё раз для другого.`;
  } catch (err) {
    status.textContent = 'Ошибка Shikimori: ' + err.message;
  }
};

$('#btn-send').onclick = () => {
  if (hls) { hls.destroy(); hls = null; }
  $('#video').removeAttribute('src');
  show('screen-handoff');
  $('#handoff-text').textContent = `Передайте устройство: ${guesser().name} угадывает`;
  $('#btn-ready').onclick = startGuess;
};

/* ---------- Угадывание ---------- */
function startGuess() {
  $('#guess-title').textContent = `${guesser().name}, угадай аниме!`;
  $('#guess-frame').src = round.frame;
  $('#tries').textContent = round.tries;
  // Варианты — список угадывающего (загаданное аниме точно там есть)
  const options = [...guesser().list].sort(() => Math.random() - 0.5);
  renderPosters($('#guess-list'), options, (a, el) => {
    if (a.id === round.anime.id) return finish(true);
    el.classList.add('wrong');
    round.tries--;
    $('#tries').textContent = round.tries;
    if (round.tries <= 0) finish(false);
  });
  show('screen-guess');
}

function finish(win) {
  // Угадал — очки угадывающему (больше за меньшее число попыток); нет — загадывающему
  const pts = win ? round.tries : 1;
  (win ? guesser() : chooser()).score += pts;
  save();
  $('#result-text').textContent = win
    ? `✅ ${guesser().name} угадал(а)! +${pts}`
    : `❌ Не угадано. +1 для ${chooser().name}`;
  $('#result-frame').src = round.frame;
  $('#result-info').innerHTML =
    `<b>${esc(round.anime.title)}</b><br><span class="hint">${esc(round.source)}</span>`;
  state.turn = 1 - state.turn; // меняемся ролями
  save();
  show('screen-result');
}
$('#btn-next').onclick = startPick;

show('screen-setup');
