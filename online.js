// Игра по сети: два устройства, ходы по очереди (как в шахматах).
// Связь — через публичный MQTT-брокер (mqtt-lite.js), комната = топик с кодом.
// Создатель комнаты — игрок 1 (host), вошедший по коду — игрок 2 (guest).
// Правильный ответ на устройство угадывающего НЕ отправляется: каждую попытку
// проверяет устройство загадывающего и отвечает «верно/неверно».

const BROKERS = { H: 'wss://broker.hivemq.com:8884/mqtt', E: 'wss://broker.emqx.io:8084/mqtt' };
const CODE_ABC = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const ONLINE_STORE = 'animeQuiz-online';
const PEER_TIMEOUT = 60000; // соперник «офлайн», если молчит дольше минуты

const rnd = n => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => CODE_ABC[b % CODE_ABC.length]).join('');

const net = {
  code: null, role: null, me: 0, client: null, topic: null,
  peer: null,          // { id, name, listSize }
  ready: { stage: null, me: false, peerStage: null, peer: false }, // «Я готов» обоих
  peerSeen: 0,
  connected: false,
  myId: (() => {
    try {
      let id = sessionStorage.getItem('aq:netid');
      if (!id) { id = 'aq' + rnd(12); sessionStorage.setItem('aq:netid', id); }
      return id;
    } catch { return 'aq' + rnd(12); }
  })(),
  retry: 0,
  closing: false,
};

/* ---------- Подключение ---------- */
async function netConnect(code) {
  const url = BROKERS[code[0]];
  if (!url) throw new Error('неверный код комнаты');
  net.closing = false;
  const client = new MiniMqtt(url, net.myId + rnd(4));
  try { await client.connect(); }
  catch (e) { logError('net:connect', e, { broker: code[0], role: net.role }); throw e; }
  net.client = client;
  net.topic = 'animequiz/v1/' + code;
  net.connected = true;
  net.retry = 0;
  client.onmessage = (_, text) => netReceive(text);
  client.onclose = () => {
    net.connected = false;
    renderNetBar();
    if (!net.closing) netReconnect();
  };
  client.subscribe(net.topic);
  renderNetBar();
  // небольшая пауза, чтобы подписка успела примениться, затем представляемся
  setTimeout(() => netSend(helloMsg(true)), 400);
}

function netReconnect() {
  const delay = Math.min(15000, 1500 * 2 ** net.retry++);
  setTimeout(async () => {
    if (net.closing || net.connected) return;
    try { await netConnect(net.code); } catch { netReconnect(); }
  }, delay);
}

function netSend(msg) {
  const ok = net.client?.publish(net.topic, JSON.stringify({ ...msg, from: net.myId, role: net.role }));
  if (!ok && msg.type !== 'ping') setNetNote('нет связи — переподключаюсь…');
  return ok;
}

// Создать комнату: пробуем брокеры по очереди, буква брокера — первая в коде
async function netCreate() {
  let lastErr;
  for (const key of Object.keys(BROKERS)) {
    const code = key + rnd(5);
    try {
      enterOnline('host', code);
      await netConnect(code);
      return;
    } catch (e) { lastErr = e; }
  }
  leaveOnline();
  throw lastErr;
}

async function netJoin(code) {
  code = code.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (code.length !== 6 || !BROKERS[code[0]]) throw new Error('код комнаты — 6 символов, например HK7Q2M');
  enterOnline('guest', code);
  try { await netConnect(code); }
  catch (e) { leaveOnline(); throw e; }
}

/* ---------- Вход/выход из сетевого режима ---------- */
function enterOnline(role, code) {
  mode = 'online';
  Object.assign(net, { role, code, me: role === 'host' ? 0 : 1, peer: null, peerSeen: 0,
    ready: { stage: null, me: false, peerStage: null, peer: false } });
  try { sessionStorage.setItem('aq:room', JSON.stringify({ role, code })); } catch {}

  // Своё сетевое состояние: мой список — из сохранённого (или из локальной игры), соперник — пустой
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(ONLINE_STORE)); } catch {}
  const mine = state.players[net.me];
  const myName = saved?.myName || mine.name;
  const myList = saved?.myList || mine.list;
  const sameRoom = saved?.code === code;
  Object.assign(state.players[net.me], { name: myName, list: myList, score: sameRoom ? saved.scores[net.me] : 0 });
  Object.assign(state.players[1 - net.me], { name: sameRoom ? saved.peerName : 'Соперник', list: sameRoom ? saved.peerList : [], score: sameRoom ? saved.scores[1 - net.me] : 0 });
  state.turn = sameRoom ? saved.turn : 0;
  state.roundNo = sameRoom ? saved.roundNo || 0 : 0;

  document.querySelectorAll('.player-card').forEach(card => {
    card.classList.toggle('hidden', +card.dataset.player !== net.me);
    refreshCard(card);
  });
  $('#net-bar').classList.remove('hidden');
  renderReady();
  $('#setup-hint').textContent = 'Отметьте аниме, которые вы смотрели. Список уйдёт сопернику — он будет загадывать из него кадры для вас.';
  renderNetBar();
  show('screen-setup');
}

function leaveOnline() {
  net.closing = true;
  net.client?.close();
  net.client = null;
  net.connected = false;
  mode = 'local';
  try { sessionStorage.removeItem('aq:room'); } catch {}
  history.replaceState(null, '', location.pathname);
  // возвращаем локальную игру как была
  const local = load();
  if (local) {
    local.players.forEach((p, i) => Object.assign(state.players[i], p));
    state.turn = local.turn;
  }
  document.querySelectorAll('.player-card').forEach(card => { card.classList.remove('hidden'); refreshCard(card); });
  $('#net-bar').classList.add('hidden');
  $('#btn-start').textContent = 'Начать игру ▶';
  $('#btn-start').classList.remove('is-ready');
  $('#btn-next').textContent = 'Следующий раунд ▶';
  $('#btn-next').classList.remove('is-ready');
  $('#ready-setup').classList.add('hidden');
  $('#ready-next').classList.add('hidden');
  $('#setup-hint').textContent = 'Отметьте галочкой аниме, которые вы смотрели. Загадывающий выбирает аниме из списка соперника.';
  show('screen-mode');
}

// Сохранение сетевой игры (вызывается из save() в app.js)
function saveOnline() {
  try {
    const me = state.players[net.me], peer = state.players[1 - net.me];
    localStorage.setItem(ONLINE_STORE, JSON.stringify({
      code: net.code, myName: me.name, myList: me.list, peerName: peer.name, peerList: peer.list,
      scores: [state.players[0].score, state.players[1].score], turn: state.turn, roundNo: state.roundNo,
    }));
  } catch {}
}

/* ---------- Сообщения ---------- */
const helloMsg = (wantReply) => {
  const me = state.players[net.me];
  return { type: 'hello', wantReply, name: me.name, list: me.list,
    readyStage: net.ready.stage, ready: net.ready.me,
    scores: [state.players[0].score, state.players[1].score], turn: state.turn, roundNo: state.roundNo };
};

// Список соперника проверяем: это данные с чужого устройства
const cleanList = list => (Array.isArray(list) ? list : []).slice(0, 2000)
  .filter(a => a && typeof a.id === 'string' && typeof a.title === 'string')
  .map(a => ({
    id: a.id.slice(0, 20), title: a.title.slice(0, 200), name: String(a.name || '').slice(0, 200),
    img: /^https:\/\//.test(a.img) ? String(a.img).slice(0, 500) : '',
    episodes: Number(a.episodes) || null,
  }));
// Кадр: снятая картинка (data:) или ссылка на картинку только с известных сайтов-источников
const okFrame = f => typeof f === 'string' && f.length < 3e6 &&
  (/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(f) ||
   /^https:\/\/([a-z0-9-]+\.)*(shikimori\.(io|one)|kitsu\.app|crunchyroll\.com|myanimelist\.net|tvmaze\.com|ytimg\.com)\/[^\s"'<>]*$/i.test(f));

let helloTimer = null;
// Имя или список изменились — сообщаем сопернику (с задержкой, чтобы не слать на каждую галочку)
function netAnnounce() {
  if (mode !== 'online') return;
  clearTimeout(helloTimer);
  helloTimer = setTimeout(() => netSend(helloMsg(false)), 800);
}

function netReceive(text) {
  let m;
  try { m = JSON.parse(text); } catch { return; }
  if (!m || m.from === net.myId || m.role === net.role) return; // своё эхо или третий лишний
  const wasOffline = !peerOnline();
  net.peerSeen = Date.now();
  if (!net.peer || net.peer.id !== m.from) net.peer = { id: m.from };

  switch (m.type) {
    case 'hello': {
      const peer = state.players[1 - net.me];
      peer.name = String(m.name || 'Соперник').slice(0, 40);
      peer.list = cleanList(m.list);
      net.peer.listSize = peer.list.length;
      // счёт и очередь берём у того, кто дальше по раундам (после переподключения)
      if ((m.roundNo || 0) > (state.roundNo || 0) && Array.isArray(m.scores)) {
        state.players[0].score = +m.scores[0] || 0;
        state.players[1].score = +m.scores[1] || 0;
        state.turn = m.turn === 1 ? 1 : 0;
        state.roundNo = m.roundNo;
      }
      if (typeof m.readyStage === 'string') { net.ready.peerStage = m.readyStage; net.ready.peer = !!m.ready; maybeGo(); }
      if (m.wantReply || wasOffline) netSend(helloMsg(false));
      // соперник вернулся, а у меня загадан кадр — отправим его заново
      if (round?.sent && !round.done && isChooser()) netSend(roundMsg());
      saveOnline();
      renderScore();
      break;
    }
    case 'start':
      if (typeof m.turn === 'number') state.turn = m.turn === 1 ? 1 : 0;
      if (typeof m.roundNo === 'number') state.roundNo = m.roundNo;
      if (!round || round.no !== state.roundNo) startPick();
      break;
    case 'round': // я угадываю
      if (isChooser() || !okFrame(m.frame) || m.no !== state.roundNo) break;
      if (round?.no === m.no && round.guessing) break; // уже угадываю этот раунд
      round = { no: m.no, frame: m.frame, tries: Math.max(1, Math.min(MAX_TRIES, +m.tries || MAX_TRIES)), guessing: true };
      startGuess();
      break;
    case 'guess': // я загадывал — проверяю попытку
      if (!isChooser() || !round?.sent || round.done || m.no !== round.no) break;
      onlineJudge(String(m.id));
      break;
    case 'verdict': // ответ на мою попытку
      if (isChooser() || !round?.guessing || m.no !== round.no) break;
      onlineVerdict(m);
      break;
    case 'ready':
      net.ready.peerStage = String(m.stage || '');
      net.ready.peer = !!m.ready;
      maybeGo();
      break;
    case 'go': // хост увидел, что готовы оба
      if (m.stage === net.ready.stage || m.stage === readyKey('setup')) doGo();
      break;
    case 'next': // соперник нажал «Следующий раунд» — начинаем и у себя
      if (m.roundNo === state.roundNo) startPick();
      break;
    case 'ping':
      break;
  }
  renderNetBar();
}

const isChooser = () => mode === 'online' && state.turn === net.me;
const peerOnline = () => Date.now() - net.peerSeen < PEER_TIMEOUT;
const roundMsg = () => ({ type: 'round', no: round.no, frame: round.frame, tries: round.tries });

// Загадывающий: проверяем попытку соперника
function onlineJudge(id) {
  const opt = state.players[1 - net.me].list.find(a => a.id === id);
  const verdict = judge(id);
  round.log = round.log || [];
  round.log.push(`${verdict.correct ? '✅' : '❌'} ${opt ? opt.title : id}`);
  if (verdict.done) {
    const res = finish(verdict.correct); // считает очки, меняет очередь, показывает результат
    netSend({ type: 'verdict', no: round.no, id, correct: verdict.correct, done: true, result: res,
      scores: [state.players[0].score, state.players[1].score], turn: state.turn, roundNo: state.roundNo });
  } else {
    netSend({ type: 'verdict', no: round.no, id, correct: false, done: false, tries: round.tries });
    showWait('Соперник угадывает…', `Осталось попыток: ${round.tries}<br>${round.log.map(esc).join('<br>')}`, round.frame);
  }
}

// Угадывающий: пришёл ответ на попытку
function onlineVerdict(m) {
  const el = $(`#guess-list .poster[data-id="${CSS.escape(String(m.id))}"]`);
  $('#guess-list').classList.remove('waiting');
  if (!m.done) {
    el?.classList.add('wrong');
    round.tries = +m.tries || 0;
    $('#tries').textContent = round.tries;
    return;
  }
  round.done = true;
  if (Array.isArray(m.scores)) {
    state.players[0].score = +m.scores[0] || 0;
    state.players[1].score = +m.scores[1] || 0;
  }
  state.turn = m.turn === 1 ? 1 : 0;
  state.roundNo = +m.roundNo || state.roundNo + 1;
  saveOnline();
  const r = m.result || {};
  showResult(String(r.text || ''), String(r.title || ''), String(r.source || ''), round.frame);
}

/* ---------- «Я готов»: этап начинается, когда готовы оба ---------- */
// Этап: setup — выбрали списки, next — после результата раунда; номер раунда — чтобы не путать этапы
const readyKey = kind => kind + ':' + (state.roundNo || 0);
const isReady = kind => net.ready.stage === readyKey(kind) && net.ready.me;

function toggleReady(kind) {
  const key = readyKey(kind);
  if (net.ready.stage !== key) Object.assign(net.ready, { stage: key, me: false });
  net.ready.me = !net.ready.me;
  netSend({ type: 'ready', stage: key, ready: net.ready.me });
  renderReady();
  maybeGo();
}

function maybeGo() {
  renderReady();
  const r = net.ready;
  if (!r.stage || !r.me || !r.peer || r.peerStage !== r.stage) return;
  // начинает хост — чтобы оба не стартовали одновременно по-разному
  if (net.role === 'host') {
    netSend({ type: 'go', stage: r.stage, turn: state.turn, roundNo: state.roundNo });
    doGo();
  }
}

function doGo() {
  Object.assign(net.ready, { stage: null, me: false, peer: false, peerStage: null });
  renderReady();
  startPick();
}

function renderReady() {
  if (mode !== 'online') return;
  const peer = state.players[1 - net.me];
  // «Я готов» — только в начале игры; посреди игры (после 1-го раунда) его нет
  const btn = $('#btn-start'), line = $('#ready-setup');
  $('#btn-next').textContent = 'Следующий раунд ▶';
  $('#ready-next').classList.add('hidden');
  if (state.roundNo > 0) {
    btn.textContent = 'Продолжить игру ▶';
    btn.classList.remove('is-ready');
    line.classList.add('hidden');
    return;
  }
  const key = readyKey('setup');
  const me = net.ready.stage === key && net.ready.me;
  const other = net.ready.peerStage === key && net.ready.peer;
  btn.textContent = me ? '✔ Я готов (нажмите, чтобы отменить)' : '✅ Я готов';
  btn.classList.toggle('is-ready', me);
  line.classList.remove('hidden');
  const peerState = !net.peer || !peerOnline() ? '⚪ не в сети' : other ? '✅ готов' : '⏳ ещё выбирает';
  line.innerHTML = `Вы: <b>${me ? '✅ готовы' : '⏳ не готовы'}</b> · ${esc(peer.name)}: <b>${peerState}</b>` +
    (me && other ? ' — начинаем…' : me ? ' — ждём соперника' : '');
}

/* ---------- Экран ожидания и панель комнаты ---------- */
function showWait(title, html = '', frame = null) {
  $('#wait-title').textContent = title;
  $('#wait-info').innerHTML = html;
  const img = $('#wait-frame');
  img.classList.toggle('hidden', !frame);
  if (frame) img.src = frame;
  show('screen-wait');
}

function setNetNote(text) { $('#net-note').textContent = text; }

function renderNetBar() {
  if (mode !== 'online') return;
  $('#net-code').textContent = net.code || '—';
  const peer = state.players[1 - net.me];
  let s;
  if (!net.connected) s = '🔴 нет связи с сервером, переподключаюсь…';
  else if (!net.peer || !peerOnline()) s = net.peer ? `🟡 ${peer.name} не в сети` : '🟡 ждём соперника — отправьте ему ссылку или код';
  else s = `🟢 ${peer.name} в сети (аниме в списке: ${peer.list.length})`;
  $('#net-status').textContent = s;
  setNetNote('');
  renderReady();
}
setInterval(() => {
  if (mode !== 'online') return;
  if (net.connected) netSend({ type: 'ping' });
  renderNetBar();
}, 20000);

/* ---------- Кнопки ---------- */
$('#btn-mode-local').onclick = () => show('screen-setup');
$('#btn-mode-online').onclick = () => show('screen-room');
$('#btn-room-back').onclick = () => show('screen-mode');

$('#btn-room-create').onclick = async () => {
  const btn = $('#btn-room-create');
  btn.disabled = true;
  $('#room-status').textContent = 'Создаю комнату…';
  try { await netCreate(); $('#room-status').textContent = ''; }
  catch (e) { $('#room-status').textContent = 'Не удалось подключиться к серверу: ' + e.message; }
  finally { btn.disabled = false; }
};

$('#btn-room-join').onclick = async () => {
  const btn = $('#btn-room-join');
  btn.disabled = true;
  $('#room-status').textContent = 'Подключаюсь…';
  try { await netJoin($('#room-code').value); $('#room-status').textContent = ''; }
  catch (e) { $('#room-status').textContent = 'Не удалось войти: ' + e.message; }
  finally { btn.disabled = false; }
};

$('#btn-copy-link').onclick = async () => {
  const link = `${location.origin}${location.pathname}?room=${net.code}`;
  try {
    if (navigator.share) await navigator.share({ title: 'Anime Quiz', text: 'Сыграем в Anime Quiz? Код комнаты: ' + net.code, url: link });
    else { await navigator.clipboard.writeText(link); setNetNote('ссылка скопирована'); }
  } catch {
    prompt('Скопируйте ссылку:', link);
  }
};

$('#btn-leave').onclick = () => {
  if (confirm('Выйти из комнаты? Соперник останется один.')) leaveOnline();
};

/* ---------- Автовход: ссылка ?room=КОД или перезагрузка страницы ---------- */
(async () => {
  const fromUrl = new URLSearchParams(location.search).get('room');
  let saved = null;
  try { saved = JSON.parse(sessionStorage.getItem('aq:room')); } catch {}
  const target = fromUrl ? { code: fromUrl.toUpperCase(), role: saved?.code === fromUrl.toUpperCase() ? saved.role : 'guest' } : saved;
  if (!target) return;
  try {
    enterOnline(target.role, target.code);
    await netConnect(target.code);
  } catch (e) {
    net.connected = false;
    renderNetBar();
    setNetNote('не удалось подключиться: ' + e.message + ' — пробую ещё…');
    netReconnect();
  }
})();
