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
const menu = document.querySelector('#menu-dialog');
const menuContent = document.querySelector('#menu-content');
const menuLinks = document.querySelectorAll('nav a[href^="#"]');
const panel = new Map(
  ['zones', 'tariffs', 'contacts'].map(id => {
    const section = document.getElementById(id);
    const anchor = document.createComment(id);
    section.before(anchor);
    return [id, { section, anchor }];
  })
);
let currentPanel;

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
    if (currentPanel === panel.get(id)) return;
    restorePanel();
    currentPanel = panel.get(id);
    menuContent.append(currentPanel.section);
    menu.setAttribute('aria-label', currentPanel.section.querySelector('h2').textContent);
    for (const item of menuLinks) {
      if (item.hash === link.hash) item.setAttribute('aria-current', 'page');
      else item.removeAttribute('aria-current');
    }
    if (!menu.open) menu.showModal();
    menu.scrollTop = 0;
    if (!reducedMotion.matches) {
      currentPanel.section.animate(
        [{ opacity: 0, transform: 'translateY(22px) scale(.98)' }, { opacity: 1, transform: 'none' }],
        { duration: 390, easing: 'cubic-bezier(.16,1,.3,1)' }
      );
    }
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

const soundToggle = document.querySelector('#sound-toggle');
let soundEnabled = true;
try { soundEnabled = localStorage.getItem('pixel-sound') !== 'off'; } catch {}
let audio;
let noise;

function updateSoundToggle() {
  soundToggle.setAttribute('aria-pressed', String(soundEnabled));
  soundToggle.textContent = soundEnabled ? 'Звук включён' : 'Звук выключен';
}
updateSoundToggle();
soundToggle.addEventListener('click', () => {
  soundEnabled = !soundEnabled;
  try { localStorage.setItem('pixel-sound', soundEnabled ? 'on' : 'off'); } catch {}
  updateSoundToggle();
});

function tone(at, pitch, endPitch, duration, volume, type = 'sine') {
  const oscillator = audio.createOscillator();
  const gain = audio.createGain();
  oscillator.type = type;
  oscillator.frequency.setValueAtTime(pitch, at);
  oscillator.frequency.exponentialRampToValueAtTime(endPitch, at + duration);
  gain.gain.setValueAtTime(volume, at);
  gain.gain.exponentialRampToValueAtTime(.001, at + duration);
  oscillator.connect(gain).connect(audio.destination);
  oscillator.start(at);
  oscillator.stop(at + duration);
}

function playShot(ricochet) {
  if (!soundEnabled || !window.AudioContext) return;
  try {
    if (!audio) {
      audio = new AudioContext();
      noise = audio.createBuffer(1, Math.ceil(audio.sampleRate * .19), audio.sampleRate);
      const samples = noise.getChannelData(0);
      for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
    }
    if (audio.state === 'suspended') audio.resume().catch(() => {});
    const at = audio.currentTime;
    const crack = audio.createBufferSource();
    const filter = audio.createBiquadFilter();
    const gain = audio.createGain();
    crack.buffer = noise;
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(6200, at);
    filter.frequency.exponentialRampToValueAtTime(330, at + .13);
    gain.gain.setValueAtTime(.22, at);
    gain.gain.exponentialRampToValueAtTime(.001, at + .15);
    crack.connect(filter).connect(gain).connect(audio.destination);
    crack.start(at);
    tone(at, 145, 41, .15, .16, 'triangle');
    if (ricochet) {
      tone(at + .045, 3200, 1150, .38, .08, 'triangle');
      tone(at + .045, 4500, 4200, .26, .035);
    }
  } catch {
    // The effect remains usable on devices with audio disabled.
  }
}

function leaveMark(control, x, y, bounds) {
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
  hole.style.left = `${Math.min(bounds.width - 3, Math.max(3, x))}px`;
  hole.style.top = `${Math.min(bounds.height - 3, Math.max(3, y))}px`;
  hole.style.rotate = `${Math.random() * 360}deg`;
  surface.append(hole);
  if (surface.childElementCount > 8) surface.firstElementChild.remove();
}

function showImpact(x, y, ricochet) {
  if (reducedMotion.matches) return;
  const effect = document.createElement('span');
  effect.className = ricochet ? 'hit-effect is-ricochet' : 'hit-effect';
  effect.setAttribute('aria-hidden', 'true');
  effect.style.left = `${x}px`;
  effect.style.top = `${y}px`;
  const angle = x > innerWidth * .6 ? 204 : -29;
  effect.style.setProperty('--ricochet-angle', `${angle}deg`);
  if (ricochet) {
    const tracer = document.createElement('span');
    tracer.className = 'hit-ricochet-tracer';
    effect.append(tracer);
  }
  for (let i = 0; i < 10; i++) {
    const spark = document.createElement('span');
    spark.className = 'hit-spark';
    spark.style.setProperty('--direction', `${i * 36 + angle}deg`);
    spark.style.setProperty('--distance', `${33 + (i % 4) * 13}px`);
    effect.append(spark);
  }
  const layer = dialog.open ? dialog : menu.open ? menu : document.body;
  layer.append(effect);
  window.setTimeout(() => effect.remove(), 480);
}

document.addEventListener('click', event => {
  if (event.target.closest('input, select, textarea, label, #sound-toggle')) return;
  if (window.getSelection()?.toString()) return;
  const control = event.target.closest('button:not(:disabled), a[href]');
  if (!control && !event.detail) return;
  const bounds = control?.getBoundingClientRect();
  const x = event.detail ? event.clientX : bounds.left + bounds.width / 2;
  const y = event.detail ? event.clientY : bounds.top + bounds.height / 2;
  if (control) leaveMark(control, x - bounds.left, y - bounds.top, bounds);
  playShot(!control);
  showImpact(x, y, !control);
}, { capture: true });
