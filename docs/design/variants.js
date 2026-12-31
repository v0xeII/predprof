// Все четыре эскиза показывают одни и те же учебные приборы.
const $ = selector => document.querySelector(selector);
const icon = name => '<svg class="i icon-'+name+'"><use href="#'+name+'"/></svg>';
const readings = [
  ['Лесная, 7, кухня', '000123', '126,000', '16,000', 'Рост 60%', 'warn'],
  ['Лесная, 7, ванная', '000200', '', '', 'Сверить фото', 'lens'],
  ['Лесная, 7, щитовая', '004815', '1 346', '160', 'В норме', 'check'],
  ['Лесная, 9, кв. 12', '002674', '', '', 'Ввести', 'edit'],
  ['Лесная, 9, кв. 12', '004962', '', '', 'Ввести', 'edit'],
  ['Лесная, 9, кв. 15', '001398', '238,638', '7,380', 'В норме', 'check'],
];
const designs = [
  ['city','Городской журнал','Обзор со штриховым рисунком города'],
  ['paper','Ведомость','Чёрно-белый журнал с крупной датой'],
  ['night','Пульт','Контрастная таблица и боковое меню'],
  ['route','Маршрут','Карта домов и показания по адресам'],
];
const date = '<span class="date">'+icon('left')+'Март 2026'+icon('right')+'</span>';
const search = '<span class="search">'+icon('search')+'Адрес или номер</span>';
const avatar = '<span class="avatar">МП</span>';
const camera = '<span class="cta">'+icon('lens')+'Снять показания</span>';
const counts = '<span>Все <b>12</b></span><span>Без показаний <b>4</b></span><span>Проверить <b>1</b></span><span>В норме <b>7</b></span>';
const header = '<div class="table-head"><span>Место установки</span><span>Показание</span><span>Расход</span><span>Статус</span></div>';
const nav = '<span class="nav"><b>Обход</b> <span>Приборы</span> <span>История</span></span>';
const bottom = '<div class="foot"><span>'+icon('book')+'Обход</span><span>'+icon('lens')+'Съёмка</span><span>'+icon('past')+'История</span></div>';

function rows(length, short = false) {
  return readings.slice(0,length).map(([name, id, n, delta, label, sign], i) => {
    const power = i === 2 || i === 4;
    const unit = '<small>'+(power ? 'кВт·ч' : 'м³')+'</small>';
    const address = short ? ['Кухня','Ванная','Щитовая'][i] : name;
    return '<div class="item"><div class="where">'+icon(power ? 'electric' : 'water')+
      '<span><b>'+address+'</b><small>№ '+id+' &nbsp; '+(power ? 'Электроэнергия' : 'Вода')+'</small></span></div>'+
      '<span class="number">'+(n ? n+' '+unit : '')+'</span><span class="used">'+(delta ? delta+' '+unit : '')+
      '</span><span class="flag '+sign+'">'+icon(sign)+label+'</span></div>';
  }).join('');
}
function city(phone) {
  return '<div class="mast"><b class="brand"><img src="../../frontend/public/mark.svg" alt="">Отсчёт</b>'+nav+
    '<span class="user">'+icon('moon')+avatar+'</span></div>'+
    '<div class="sky"><div class="big-title">Обходный лист</div>'+date+
    '<div class="total">Снято <b>8 из 12</b><i></i></div>'+camera+
    '<img src="street.svg" alt=""></div>'+
    '<div class="tools"><div class="counts">'+counts+'</div>'+search+'</div>'+header+rows(phone ? 4 : 3)+bottom;
}
function paper(phone) {
  return '<div class="mast"><b class="brand">Отсчёт</b>'+nav+avatar+'</div>'+
    '<div class="edition"><div>Март 2026</div><div class="fraction"><i>Снято показаний</i><b>8</b> из 12</div>'+camera+'</div>'+
    '<div class="tools"><div class="counts">'+counts+'</div>'+search+'</div>'+header+rows(5)+bottom;
}
function night(phone) {
  return '<div class="rail"><b class="brand"><i></i>Отсчёт</b>'+
    '<div class="menu"><span>'+icon('book')+'Обход</span><span>'+icon('lens')+'Съёмка</span><span>'+icon('water')+'Приборы</span><span>'+icon('past')+'История</span></div>'+
    '<span class="user">'+avatar+'<span>Марина Петрова</span></span></div>'+
    '<div class="console"><div class="toolbar"><div class="big-title">Показания</div>'+date+camera+'</div>'+
    '<div class="signal"><div class="frac"><b>08</b> из 12</div><div class="blocks">'+
    '<i></i>'.repeat(12)+'</div></div><div class="tools"><div class="counts">'+counts+'</div>'+search+'</div>'+header+
    rows(phone ? 5 : 4)+'</div>'+bottom;
}
function route() {
  return '<div class="mast"><b class="brand">'+icon('map')+'Отсчёт</b>'+
    '<span class="nav"><b>Маршрут</b> <span>Приборы</span> <span>История</span></span>'+date+avatar+'</div>'+
    '<div class="trip"><div class="map-area"><img src="route-map.svg" alt=""></div>'+
    '<div class="stop"><div class="summary"><span>Снято <b>8 из 12</b></span>'+search+'</div>'+
    '<div class="current"><div class="big-title">Лесная, 7</div><span class="arrows">'+icon('left')+icon('right')+'</span></div>'+
    rows(3,true)+camera+'</div></div>'+bottom;
}
const renderers = { city, paper, night, route };
const dialog = $('dialog');
let phone = matchMedia('(max-width: 700px)').matches;
let selected = 0;
const sizes = new ResizeObserver(entries => {
  for (const {target, contentRect} of entries) {
    target.firstElementChild.style.transform = 'scale('+contentRect.width/(phone ? 390 : 1040)+')';
  }
});
function preview(i) {
  const key = designs[i][0];
  return '<span class="viewport" aria-hidden="true"><span class="app '+key+'">'+renderers[key](phone)+'</span></span>';
}
function enlarge(i) {
  selected = (i+designs.length) % designs.length;
  $('#name').textContent = (selected+1)+'. '+designs[selected][1];
  if ($('#big .viewport')) sizes.unobserve($('#big .viewport'));
  $('#big').innerHTML = preview(selected);
  if (!dialog.open) dialog.showModal();
  sizes.observe($('#big .viewport'));
}
function draw() {
  sizes.disconnect();
  document.body.classList.toggle('phone',phone);
  document.querySelectorAll('[data-mode]').forEach(button => {
    button.setAttribute('aria-pressed', (button.dataset.mode==='narrow') === phone);
  });
  $('#options').innerHTML = designs.map(([,title,description],i) =>
    '<button class="choice" aria-label="Увеличить. '+title+'. '+description+'"><span class="title"><span class="index">0'+(i+1)+'</span>'+
    title+icon('expand')+'</span>'+preview(i)+'</button>').join('');
  document.querySelectorAll('.choice').forEach((button,i) => {
    sizes.observe(button.querySelector('.viewport'));
    button.onclick = () => enlarge(i);
  });
}
document.querySelectorAll('[data-mode]').forEach(button => {
  button.onclick = () => {
    phone = button.dataset.mode === 'narrow';
    draw();
  };
});
$('#prev').onclick = () => enlarge(selected-1);
$('#next').onclick = () => enlarge(selected+1);
$('#exit').onclick = () => dialog.close();
dialog.onkeydown = event => {
  if (event.key === 'ArrowLeft') enlarge(selected-1);
  if (event.key === 'ArrowRight') enlarge(selected+1);
};
dialog.onclick = event => { if (event.target === dialog) dialog.close(); };
draw();
