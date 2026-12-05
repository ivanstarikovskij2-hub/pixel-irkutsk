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
