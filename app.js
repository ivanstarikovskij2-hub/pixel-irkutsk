const zones = {
  pc: {
    tag: 'ПК-ЗОНА', title: 'Игровые ПК', image: 'arena.jpg',
    description: 'Выбери время для соло-сессии или игры с друзьями. Попроси администратора подобрать соседние места для команды.'
  },
  ps: {
    tag: 'TV-ЗОНА', title: 'PlayStation 5', image: 'console.jpg',
    description: 'Запланируй игру на PlayStation 5 с друзьями. Уточни у администратора доступные игры и число геймпадов.'
  }
};

let activeZone = 'pc';
const zoneButtons = document.querySelectorAll('.zone');
for (const button of zoneButtons) {
  button.addEventListener('click', () => {
    activeZone = button.dataset.zone;
    const zone = zones[activeZone];
    document.querySelector('#zone-tag').textContent = zone.tag;
    document.querySelector('#zone-title').textContent = zone.title;
    document.querySelector('#zone-description').textContent = zone.description;
    document.querySelector('#zone-image').src = zone.image;
    for (const item of zoneButtons) item.setAttribute('aria-pressed', String(item === button));
  });
}

const dialog = document.querySelector('#booking-dialog');
const form = document.querySelector('#booking-form');
const request = document.querySelector('#request');
const message = document.querySelector('#message');
const feedback = document.querySelector('#feedback');
const irkutskDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Irkutsk' });
let tariffRequest = false;

for (const button of document.querySelectorAll('.booking')) {
  button.addEventListener('click', () => {
    tariffRequest = Boolean(button.dataset.preselect);
    document.querySelector('#booking-title').textContent = tariffRequest ? 'Уточнить тариф' : 'Запрос на бронь';
    form.elements.zone.value = button.dataset.preselect ?? activeZone;
    const today = irkutskDate.format(new Date());
    form.elements.date.min = today;
    if (form.elements.date.value < today) form.elements.date.value = today;
    request.hidden = true;
    feedback.textContent = '';
    dialog.showModal();
  });
}

document.querySelector('.close').addEventListener('click', () => dialog.close());
form.addEventListener('input', () => {
  request.hidden = true;
  feedback.textContent = '';
});
form.addEventListener('submit', event => {
  event.preventDefault();
  const data = new FormData(form);
  const [year, month, day] = data.get('date').split('-');
  const question = tariffRequest ? 'Подскажите, пожалуйста, стоимость и наличие мест.' : 'Есть свободные места и сколько это будет стоить?';
  message.value = `Здравствуйте! Интересует ${zones[data.get('zone')].title}, ${day}.${month}.${year} в ${data.get('time')}, ${data.get('players')} чел., на ${data.get('duration')}. ${question}`;
  request.hidden = false;
  feedback.textContent = 'Скопируй текст и отправь его администратору.';
});
document.querySelector('#copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(message.value);
    feedback.textContent = 'Сообщение скопировано.';
  } catch {
    message.select();
    feedback.textContent = 'Текст выделен. Скопируй его через меню устройства.';
  }
});

const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

document.addEventListener('click', event => {
  const control = event.target.closest('button:not(:disabled), a[href]');
  if (!control || control.matches('.brand, nav a')) return;

  const bounds = control.getBoundingClientRect();
  const x = event.detail ? event.clientX - bounds.left : bounds.width / 2;
  const y = event.detail ? event.clientY - bounds.top : bounds.height / 2;
  const clamp = (value, limit) => Math.min(limit - 4, Math.max(4, value));

  control.classList.add('hit-control');
  let surface = control.querySelector('.hit-surface');
  if (!surface) {
    surface = document.createElement('span');
    surface.className = 'hit-surface';
    surface.setAttribute('aria-hidden', 'true');
    control.append(surface);
  }

  const hole = document.createElement('span');
  hole.className = 'hit-hole';
  hole.style.left = `${clamp(x, bounds.width)}px`;
  hole.style.top = `${clamp(y, bounds.height)}px`;
  hole.style.rotate = `${Math.random() * 360}deg`;
  surface.append(hole);
  if (surface.childElementCount > 8) surface.firstElementChild.remove();

  if (reducedMotion.matches) return;

  const effect = document.createElement('span');
  effect.className = 'hit-effect';
  effect.setAttribute('aria-hidden', 'true');
  effect.style.left = `${bounds.left + x}px`;
  effect.style.top = `${bounds.top + y}px`;
  for (let i = 0; i < 6; i++) {
    const spark = document.createElement('span');
    spark.className = 'hit-spark';
    spark.style.setProperty('--direction', `${i * 60 - 25}deg`);
    spark.style.setProperty('--distance', `${18 + (i % 3) * 9}px`);
    effect.append(spark);
  }
  // Keep the flash in the dialog's top layer when a modal is open.
  const layer = dialog.open ? dialog : document.body;
  layer.append(effect);
  window.setTimeout(() => effect.remove(), 320);
}, { capture: true });
