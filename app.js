const zones = {
  pc: {
    tag: 'ПК-ЗОНА', title: 'Игровые ПК', image: 'night-pc.jpg', bookingImage: 'night-book.jpg',
    description: 'Выбери время для соло-сессии или игры с друзьями. Попроси администратора подобрать соседние места для команды.'
  },
  ps: {
    tag: 'TV-ЗОНА', title: 'PlayStation 5', image: 'console.jpg', bookingImage: 'console.jpg',
    description: 'Запланируй игру на PlayStation 5 с друзьями. Уточни у администратора доступные игры и число геймпадов.'
  }
};

let activeZone = 'pc';
const zoneButtons = document.querySelectorAll('.zone');
function selectZone(id) {
  activeZone = id;
  const zone = zones[id];
  document.querySelector('#zone-tag').textContent = zone.tag;
  document.querySelector('#zone-title').textContent = zone.title;
  document.querySelector('#zone-description').textContent = zone.description;
  document.querySelector('#zone-image').src = zone.image;
  document.querySelector('#zone-image').alt = id === 'ps' ? 'PlayStation 5 и геймпад DualSense' : 'Игровые компьютеры PiXEL';
  document.querySelector('#zone-photo-source').hidden = id === 'ps';
  document.querySelector('#zone-device-caption').hidden = id !== 'ps';
  menu.dataset.zone = id;
  reveal(document.querySelector('.zone-card'));
  for (const item of zoneButtons) item.setAttribute('aria-pressed', String(item.dataset.zone === id));
}
for (const button of zoneButtons) {
  button.addEventListener('click', () => selectZone(button.dataset.zone));
}

const dialog = document.querySelector('#booking-dialog');
const form = document.querySelector('#booking-form');
const request = document.querySelector('#request');
const message = document.querySelector('#message');
const feedback = document.querySelector('#feedback');
const irkutskDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Irkutsk' });
let tariffRequest = false;

function updateBookingPhoto() {
  const zone = zones[form.elements.zone.value];
  document.querySelector('#booking-image').src = zone.bookingImage;
  document.querySelector('#booking-photo-source').hidden = form.elements.zone.value === 'ps';
  document.querySelector('#booking-device-caption').hidden = form.elements.zone.value !== 'ps';
  document.querySelector('#booking-zone').textContent = zone.title;
}

form.elements.zone.addEventListener('change', updateBookingPhoto);

for (const button of document.querySelectorAll('.booking')) {
  button.addEventListener('click', () => {
    tariffRequest = Boolean(button.dataset.preselect);
    document.querySelector('#booking-title').textContent = tariffRequest ? 'Уточнить тариф' : 'Запрос на бронь';
    form.elements.zone.value = button.dataset.preselect ?? activeZone;
    updateBookingPhoto();
    const today = irkutskDate.format(new Date());
    form.elements.date.min = today;
    if (form.elements.date.value < today) form.elements.date.value = today;
    request.hidden = true;
    form.hidden = false;
    dialog.dataset.mode = tariffRequest ? 'tariff' : 'booking';
    form.querySelector('button[type=submit]').textContent = window.pixelAccount?.available && !tariffRequest ? 'Отправить заявку' : 'Подготовить сообщение';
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
  if (window.pixelAccount?.available && !tariffRequest) {
    window.pixelAccount.reserve(form, feedback);
    return;
  }
  const data = new FormData(form);
  const [year, month, day] = data.get('date').split('-');
  const question = tariffRequest ? 'Подскажите, пожалуйста, стоимость и наличие мест.' : 'Есть свободные места и сколько это будет стоить?';
  message.value = `Здравствуйте! Интересует ${zones[data.get('zone')].title}, ${day}.${month}.${year} в ${data.get('time')}, ${data.get('players')} чел., на ${data.get('duration')}. ${question}`;
  request.hidden = false;
  form.hidden = true;
  dialog.dataset.mode = 'message';
  document.querySelector('#booking-title').textContent = 'Сообщение для клуба';
  feedback.textContent = 'Скопируй текст и отправь его администратору.';
  reveal(request);
  message.focus();
});
document.querySelector('#edit-request').addEventListener('click', () => {
  request.hidden = true;
  form.hidden = false;
  feedback.textContent = '';
  dialog.dataset.mode = tariffRequest ? 'tariff' : 'booking';
  document.querySelector('#booking-title').textContent = tariffRequest ? 'Уточнить тариф' : 'Запрос на бронь';
  reveal(form);
  form.elements.zone.focus();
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
const menu = document.querySelector('#menu-dialog');
const menuContent = document.querySelector('#menu-content');
const menuLinks = document.querySelectorAll('a[href="#zones"], a[href="#tariffs"], a[href="#contacts"]');
const panel = new Map(
  ['zones', 'tariffs', 'contacts'].map(id => {
    const section = document.getElementById(id);
    const anchor = document.createComment(id);
    section.before(anchor);
    return [id, { section, anchor }];
  })
);
let currentPanel;
document.body.classList.add('panel-navigation');

function reveal(element) {
  if (reducedMotion.matches) return;
  for (const animation of element.getAnimations()) animation.cancel();
  element.animate(
    [{ opacity: 0, transform: 'translateY(22px) scale(.98)' }, { opacity: 1, transform: 'none' }],
    { duration: 390, easing: 'cubic-bezier(.16,1,.3,1)' }
  );
}

function restorePanel() {
  if (!currentPanel) return;
  currentPanel.anchor.after(currentPanel.section);
  currentPanel = undefined;
}

for (const link of menuLinks) {
  link.addEventListener('click', event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    const id = link.hash.slice(1);
    if (link.dataset.zoneLink) selectZone(link.dataset.zoneLink);
    if (currentPanel === panel.get(id)) return;
    restorePanel();
    currentPanel = panel.get(id);
    menuContent.append(currentPanel.section);
    menu.dataset.section = id;
    menu.dataset.zone = activeZone;
    menu.setAttribute('aria-label', currentPanel.section.querySelector('h2').textContent);
    for (const item of menuLinks) {
      if (item.hash === link.hash) item.setAttribute('aria-current', 'page');
      else item.removeAttribute('aria-current');
    }
    if (!menu.open) menu.showModal();
    menu.scrollTop = 0;
    reveal(currentPanel.section);
    const heading = currentPanel.section.querySelector('h2');
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  });
}
menu.querySelector('.menu-back').addEventListener('click', () => menu.close());
menu.querySelector('.brand').addEventListener('click', () => menu.close());
menu.addEventListener('close', () => {
  restorePanel();
  for (const item of menuLinks) item.removeAttribute('aria-current');
});

const actionDialog = document.querySelector('#action-dialog');
const actionLink = document.querySelector('#action-link');
for (const link of document.querySelectorAll('.contact-action')) {
  link.addEventListener('click', event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    document.querySelector('#action-title').textContent = link.textContent;
    document.querySelector('#action-description').textContent = link.dataset.description;
    actionLink.href = link.href;
    actionLink.textContent = link.dataset.confirm;
    actionDialog.showModal();
  });
}
actionDialog.querySelector('.close').addEventListener('click', () => actionDialog.close());


