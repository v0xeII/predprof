// Изолированный макет. Все изменения живут только до перезагрузки вкладки.
const $ = selector => document.querySelector(selector);
const icon = (id, cls = id) =>
  '<svg class="icon '+cls+'" aria-hidden="true"><use href="#'+id+'"/></svg>';
const photo = '<img class="photo" src="../../examples/water-125.jpg" alt="Учебный водомер, на шкале 00125,000 м³">';
const months = ['Февраль 2026', 'Март 2026'];
const states = [
  ['', 'Все'],
  ['missing', 'Без показаний'],
  ['attention', 'На проверку'],
  ['normal', 'В норме'],
];
// Номер, место, ресурс, февральское значение, расход в феврале, итог за март.
const meters = [
  ['000123', 'Лесная, 7, кухня', 'water', 110, 10, 126],
  ['000200', 'Лесная, 7, ванная', 'water', 115, 9, null],
  ['004815', 'Лесная, 7, щитовая', 'power', 1186, 152, 1346],
  ['002674', 'Лесная, 9, кв. 12', 'water', 314.42, 8.3, null],
  ['004962', 'Лесная, 9, кв. 12', 'power', 4028, 205, null],
  ['001398', 'Лесная, 9, кв. 15', 'water', 231.258, 8, 238.638],
  ['000836', 'Садовая, 12, кв. 6', 'water', 189.578, 5, 194.32],
  ['005614', 'Садовая, 12, кв. 8', 'power', 4738, 110, 4840],
  ['002138', 'Садовая, 12, кв. 17', 'water', null, null, null],
  ['004651', 'Садовая, 14, кв. 10', 'power', 6423, 224, 6642],
  ['006053', 'Садовая, 14, кв. 10', 'water', 694.28, 12, 703.4],
  ['009107', 'Садовая, 14, кв. 18', 'water', 362.156, 8, 370.356],
].map(([id, name, kind, before, previous, current], i) => {
  const day = String(i === 0 ? 8 : i === 2 ? 15 : i+7).padStart(2,'0');
  return {
    id, name, kind, day, unit: kind === 'water' ? 'м³' : 'кВт·ч',
    digits: kind === 'water' ? 3 : 0,
    entries: [
      before === null ? null : { value:before, delta:previous, raw:before },
      current === null ? null : {
        value:current, delta:current-before, raw:i === 0 ? 125 : current,
        photo:i === 0, note:i === 0 ? 'Сверено на месте' : '',
      },
    ],
  };
});
let month = 1;
let filter = '';
const drafts = new Map();
const dialog = $('dialog');
const detail = $('#detail');
const query = $('#query');
const resource = $('#resource');
const find = id => meters.find(m => m.id === id);
const format = (m,n) => n === null ? '—' :
  n.toLocaleString('ru-RU',{ minimumFractionDigits:m.digits, maximumFractionDigits:m.digits });
function original(m,raw,value) {
  const saved = format(m,value);
  const digits = [...format(m,raw)].reverse().map((digit,i) =>
    value !== null && /[0-9]/.test(digit) && digit !== saved.at(-i-1)
      ? '<span class="changed">'+digit+'</span>' : digit
  ).reverse().join('');
  return digits+' '+m.unit;
}
const measure = (m,n) => n === null ? '—' : format(m,n)+' <span class="unit">'+m.unit+'</span>';
const date = (m,i) => m.day+(i ? '.03' : '.02')+'.2026';
const writable = m => !m.entries[month] && !m.entries[month+1];
const place = m => '<span class="place">'+icon(m.kind)+'<b>'+m.name+'</b><small><span>№ '+m.id+'</span><span>'+
  (m.kind === 'water' ? 'Вода' : 'Электроэнергия')+'</span></small></span>';
const draftKey = m => month+'-'+m.id;
function action(m) {
  if (drafts.has(draftKey(m))) return ['Черновик','edit'];
  return m.id === '000200' ? ['Сверить фото','camera'] : ['Ввести','edit'];
}
function readFilters() {
  const params = new URLSearchParams(location.search);
  month = params.get('month') === '2026-02' ? 0 : 1;
  filter = states.find(([state]) => state === params.get('status'))?.[0] || '';
  resource.value = ['water','power'].includes(params.get('resource')) ? params.get('resource') : '';
  query.value = params.get('q') || '';
}
function writeFilters() {
  const url = new URL(location.href);
  for (const [key,value] of Object.entries({
    month:month ? '' : '2026-02', status:filter, resource:resource.value, q:query.value,
  })) {
    if (value) url.searchParams.set(key,value);
    else url.searchParams.delete(key);
  }
  if (url.href !== location.href) {
    // Некоторые браузеры ограничивают History API при открытии локального файла.
    try { history.replaceState(null,'',url); } catch (error) {
      if (error.name !== 'SecurityError') throw error;
    }
  }
}

function status(m,i) {
  const entry = m.entries[i];
  const prev = m.entries[i-1];
  if (!entry) return writable(m) ? ['missing',...action(m)] : ['missing','Пропуск','past'];
  if (prev && entry.value < prev.value) return ['attention','Снижение','warn'];
  if (prev?.delta > 0 && entry.delta > prev.delta * 1.5 + 1e-8) {
    return ['attention','Рост '+Math.round((entry.delta/prev.delta-1)*100)+'%','warn'];
  }
  return ['normal','В норме','check'];
}

function row(m) {
  const entry = m.entries[month];
  const [state,label,sign] = status(m,month);
  const target = writable(m) ? 'entry' : 'history';
  const display = (n) => '<span>'+format(m,n)+'</span><span class="unit">'+m.unit+'</span>';
  const reading = entry ? '<span class="value">'+display(entry.value)+'<small>'+date(m,month)+'</small></span>' : '';
  const usage = entry?.delta != null ? '<span class="consumption">'+display(entry.delta)+'</span>' : '';
  return '<button class="meter-row row '+state+'" data-id="'+m.id+'" data-view="'+target+'">'+place(m)+
    reading+usage+'<span class="status '+(state === 'attention' ? 'check' : state)+'">'+icon(sign)+label+'</span></button>';
}
function matches(m,term) {
  return (m.name+' '+m.id).toLowerCase().includes(term.trim().toLowerCase());
}
function drawList() {
  writeFilters();
  const order = ['attention','missing','normal'];
  const list = meters.filter(m => (!filter || status(m,month)[0] === filter) &&
    (!resource.value || m.kind === resource.value) && matches(m,query.value));
  list.sort((a,b) => order.indexOf(status(a,month)[0])-order.indexOf(status(b,month)[0]));
  const filtered = filter || resource.value || query.value.trim();
  $('#matches').innerHTML = filtered ? '<span>В списке '+list.length+' из '+meters.length+
    '</span><button class="subtle" id="clear">Сбросить</button>' : '';
  $('#rows').innerHTML = list.map(row).join('') || '<p class="empty">Таких приборов нет. Измените поиск или сбросьте фильтры.</p>';
}
function refresh() {
  $('#period').textContent = months[month];
  $('#older').disabled = !month;
  $('#newer').disabled = month === months.length-1;
  const done = meters.filter(m => m.entries[month]).length;
  $('#progress').innerHTML = 'Снято <strong>'+done+' из '+meters.length+'</strong>';
  $('#track').style.setProperty('--total',meters.length);
  $('#track').style.setProperty('--done',100*done/meters.length+'%');
  $('#states').innerHTML = states.map(([state,title]) => {
    const count = state ? meters.filter(m => status(m,month)[0] === state).length : meters.length;
    return '<button class="state '+(state === 'attention' ? 'check' : state)+'" data-filter="'+state+'" aria-pressed="'+(state === filter)+'" '+
      (!count && state !== filter ? 'disabled' : '')+'><span>'+title+'</span><b>'+count+'</b></button>';
  }).join('');
  for (const button of document.querySelectorAll('[data-pick="entry"]')) {
    button.disabled = !meters.some(writable);
  }
  drawList();
}
let returnToList = null;
function show(title,html) {
  $('#back').hidden = !returnToList;
  $('#modal-title').textContent = title;
  detail.innerHTML = html;
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
  $('#modal-title').focus();
}
function picker(view,term = '',focusId = '') {
  returnToList = null;
  const entry = view === 'entry';
  const options = meters.filter(m => !entry || writable(m));
  show(entry ? 'Внести показание' : 'История прибора',
    '<input type="search" aria-label="Найти прибор" placeholder="Адрес или номер"><div id="options"></div>');
  const search = detail.querySelector('input');
  function suggest() {
    $('#options').innerHTML = options.filter(m => matches(m,search.value)).map(m =>
      '<button class="pick" data-id="'+m.id+'" data-view="'+view+'">'+place(m)+
      (entry ? '<small>'+action(m)[0]+'</small>' : '')+icon('next')+'</button>'
    ).join('') || '<p class="empty" role="status">Приборов с таким адресом или номером нет.</p>';
  }
  search.value = term;
  search.oninput = suggest;
  suggest();
  const active = focusId && detail.querySelector('[data-id="'+focusId+'"]');
  (active || search).focus();
}
function historyFor(m) {
  const logs = [month,1-month].map(i => {
    const entry = m.entries[i];
    if (!entry) return '';
    const [state,label] = status(m,i);
    const source = entry.raw === null ? 'Введено вручную' : 'Распознано '+original(m,entry.raw,entry.value)+
      (entry.raw === entry.value ? '' : ' (исправлено)');
    return '<section class="log '+(i === month ? 'active' : '')+'"><div class="pair"><b>'+date(m,i)+
      '</b><strong>'+measure(m,entry.value)+'</strong></div><div class="pair"><span>'+
      (entry.delta === null ? (m.entries[i-1] ? 'Сброс счётчика' : 'Первое показание') : 'Расход '+measure(m,entry.delta))+
      '</span><span class="'+(state === 'attention' ? 'warn' : 'normal-text')+'">'+label+'</span></div>'+
      (entry.photo ? photo : '')+'<p>'+source+'</p><p id="note-'+i+'"></p></section>';
  }).join('');
  show('История', '<div class="detail-place">'+place(m)+'</div>'+
    (!m.entries[month] ? '<p class="pair">'+(writable(m) ? 'За выбранный месяц показаний нет.' :
      'В феврале показаний нет. Уже есть мартовский замер, поэтому внести более ранний нельзя.')+'</p>' : '')+logs+
    (writable(m) ? '<button data-id="'+m.id+'" data-view="entry" class="primary">Внести показание</button>' : ''));
  m.entries.forEach((entry,i) => { if (entry?.note) $('#note-'+i).textContent = entry.note; });
}
function entryFor(m) {
  if (m.entries[month+1]) return historyFor(m);
  const prev = m.entries[month-1];
  const raw = m.id === '000200' ? 124 : null;
  const key = month+'-'+m.id;
  const draft = drafts.get(key) ?? { value:raw === null ? '' : format(m,raw), note:'', reset:false };
  const instructions = raw === null ? '' : photo+'<div class="pair"><span id="raw">Распознано '+measure(m,raw)+
    '</span><button class="subtle" id="restore" type="button">Вернуть</button></div>';
  show(raw === null ? 'Ввод показания' : 'Сверка по фото', '<div class="detail-place">'+place(m)+'</div>'+instructions+
    '<form><label for="value">Показание, '+m.unit+'</label>'+
    '<input id="value" required inputmode="decimal" autocomplete="off" aria-describedby="validation">'+
    '<div class="pair"><span>'+(prev ? date(m,month-1)+'&ensp;'+measure(m,prev.value) : 'Первое показание')+
    '</span><span id="delta"></span></div><p id="validation" role="alert"></p>'+
    '<label id="decrease" hidden><input type="checkbox">Подтверждаю сброс счётчика</label>'+
    '<label>Комментарий<input id="comment" maxlength="500" placeholder="Необязательно"></label>'+
    '<button class="primary" type="submit">Сохранить за '+date(m,month)+'</button></form>');
  const field = $('#value');
  const comment = $('#comment');
  const reset = $('#decrease input');
  const submit = detail.querySelector('[type=submit]');
  field.value = draft.value;
  comment.value = draft.note;
  reset.checked = draft.reset;
  function verify() {
    const text = field.value.replace(',','.');
    const n = Number(text);
    const valid = /^\d{1,5}([.]\d+)?$/.test(text) && (text.split('.')[1]?.length ?? 0) <= m.digits;
    const lower = valid && prev && n < prev.value;
    const delta = valid && prev && !lower ? n-prev.value : null;
    field.setAttribute('aria-invalid', Boolean(text && !valid));
    $('#decrease').hidden = !lower;
    comment.required = Boolean(lower);
    comment.placeholder = lower ? 'Укажите причину сброса' : 'Необязательно';
    $('#validation').textContent = text && !valid ? (m.digits ? 'До 5 цифр перед запятой и до 3 после неё.' :
      'Введите целое число от 0 до 99 999.') : lower ? 'Показание ниже предыдущего. Проверьте число или подтвердите сброс.' : '';
    $('#delta').innerHTML = delta === null ? '' : 'Расход '+measure(m,delta);
    submit.disabled = !valid || Boolean(lower && (!reset.checked || !comment.value.trim()));
    if ($('#restore')) {
      $('#restore').disabled = n === raw;
      $('#raw').innerHTML = 'Распознано '+original(m,raw,valid ? n : null);
    }
    return {value:n, raw, delta, note:comment.value.trim(), photo:raw !== null};
  }
  function update() {
    if (!field.value && !comment.value && raw === null) drafts.delete(key);
    else drafts.set(key,{value:field.value, note:comment.value, reset:reset.checked});
    const flag = $('.row[data-id="'+m.id+'"] .status');
    if (flag) flag.innerHTML = icon(action(m)[1])+action(m)[0];
    verify();
  }
  field.oninput = () => { reset.checked = false; update(); };
  comment.oninput = reset.onchange = update;
  if ($('#restore')) $('#restore').onclick = () => { field.value = format(m,raw); field.oninput(); field.focus(); };
  detail.querySelector('form').onsubmit = event => {
    event.preventDefault();
    const entry = verify();
    if (submit.disabled) return;
    m.entries[month] = entry;
    drafts.delete(key);
    dialog.close();
    if (filter && !meters.some(item => status(item,month)[0] === filter)) filter = '';
    refresh();
    const target = document.querySelector('.row[data-id="'+m.id+'"]') || $('#states button:not(:disabled)') || query;
    target.focus();
    $('#notice').textContent = 'Показание прибора № '+m.id+' сохранено в демо.';
  };
  verify();
}
function theme(dark) {
  document.documentElement.toggleAttribute('data-dark',dark);
  $('#theme').innerHTML = icon(dark ? 'sun' : 'moon');
  $('#theme').setAttribute('aria-label',dark ? 'Светлая тема' : 'Тёмная тема');
}
$('#theme').onclick = () => theme(!document.documentElement.hasAttribute('data-dark'));
$('#profile').onclick = () => {
  show('Марина Петрова','<p>Демо для обходчика</p><p class="pair">Это макет с учебными показаниями. Для прибора № 000200 подготовлен снимок. Другие пропуски можно заполнить вручную.</p>'+
    '<p>Изменения хранятся до перезагрузки страницы.</p><button class="primary" id="reset">Начать заново</button>');
  $('#reset').onclick = () => {
    month = 1;
    filter = resource.value = query.value = '';
    writeFilters();
    location.reload();
  };
};
$('#exit').onclick = () => dialog.close();
$('#back').onclick = () => returnToList?.();
dialog.onclose = () => { returnToList = null; };
query.oninput = resource.onchange = drawList;
document.addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button) return;
  const {filter:state,pick,id,view} = button.dataset;
  if (pick) picker(pick);
  if (id) {
    if (button.classList.contains('pick')) {
      const term = detail.querySelector('input').value;
      returnToList = () => picker(view,term,id);
    }
    if (view === 'entry') entryFor(find(id));
    else historyFor(find(id));
  }
  if (state !== undefined) {
    filter = state === filter ? '' : state;
    refresh();
    document.querySelector('[data-filter="'+state+'"]').focus({preventScroll:true});
  }
  if (button.id === 'clear') {
    filter = resource.value = query.value = '';
    refresh();
    query.focus();
  }
  if (button.id === 'older' || button.id === 'newer') {
    month += button.id === 'older' ? -1 : 1;
    filter = '';
    refresh();
    $(month ? '#older' : '#newer').focus({preventScroll:true});
  }
});
window.onpopstate = () => {
  if (dialog.open) dialog.close();
  readFilters();
  refresh();
};
readFilters();
theme(matchMedia('(prefers-color-scheme: dark)').matches);
refresh();
