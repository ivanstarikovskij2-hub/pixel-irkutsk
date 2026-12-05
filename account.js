const accountDialog = document.querySelector('#account-dialog');
const accountForm = document.querySelector('#account-form');
const sessionPanel = document.querySelector('#account-session');
const accountList = document.querySelector('#account-list');
const accountStatus = document.querySelector('#account-status');
const accountTitle = document.querySelector('#account-title');
const accountOpen = document.querySelector('#account-open');
const dateLabel = new Intl.DateTimeFormat('ru-RU', { timeZone: 'Asia/Irkutsk', dateStyle: 'medium', timeStyle: 'short' });
const statusLabels = { pending: 'Ждёт подтверждения', confirmed: 'Подтверждена', declined: 'Отклонена' };
let accountUser;

async function api(endpoint, data) {
  const response = await fetch('/api/' + endpoint, data ? {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data)
  } : { cache: 'no-store' });
  if (!response.headers.get('content-type')?.includes('application/json')) throw Error('Сервер бронирования недоступен.');
  const result = await response.json();
  if (!response.ok) throw Error(result.error);
  return result;
}

async function refreshAccount() {
  ({ user: accountUser } = await api('session'));
  accountForm.hidden = Boolean(accountUser);
  sessionPanel.hidden = !accountUser;
  const admin = accountUser?.role === 'admin';
  accountTitle.textContent = admin ? 'Кабинет администратора' : 'Личный кабинет';
  if (!accountUser) return;
  const { rows } = await api('bookings');
  accountList.replaceChildren();
  if (!rows.length) accountList.textContent = 'Заявок пока нет.';
  for (const row of rows) {
    const card = document.createElement('article');
    card.className = 'account-booking';
    const title = document.createElement('strong');
    title.textContent = `#${row.id} · ${row.zone === 'ps' ? 'PlayStation 5' : 'Игровые ПК'} · ${statusLabels[row.status]}`;
    const detail = document.createElement('p');
    detail.textContent = `${dateLabel.format(row.start)} · ${row.minutes / 60} ч · ${row.players} чел.${admin ? ' · ' + row.name : ''}`;
    card.append(title, detail);
    if (admin && row.status === 'pending') {
      for (const [status, caption] of [['confirmed','Подтвердить'],['declined','Отклонить']]) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'button outline';
        button.textContent = caption;
        button.addEventListener('click', async () => {
          try { await api('decision', { id: row.id, status }); await refreshAccount(); accountStatus.textContent = 'Статус обновлён.'; }
          catch (error) { accountStatus.textContent = error.message; }
        });
        card.append(button);
      }
    }
    accountList.append(card);
  }
}

async function openAccount() {
  accountStatus.textContent = '';
  if (!accountDialog.open) accountDialog.showModal();
  try { await refreshAccount(); } catch (error) { accountStatus.textContent = error.message; }
}
accountOpen.addEventListener('click', openAccount);
accountDialog.querySelector('.close').addEventListener('click', () => accountDialog.close());
accountForm.addEventListener('submit', async event => {
  event.preventDefault();
  const endpoint = event.submitter?.value === 'register' ? 'register' : 'login';
  try {
    await api(endpoint, Object.fromEntries(new FormData(accountForm)));
    accountForm.reset();
    await refreshAccount();
    accountStatus.textContent = 'Вход выполнен. Можно отправить заявку на бронь.';
  } catch (error) { accountStatus.textContent = error.message; }
});
document.querySelector('#account-logout').addEventListener('click', async () => {
  try { await api('logout', {}); await refreshAccount(); accountStatus.textContent = 'Ты вышел из кабинета.'; }
  catch (error) { accountStatus.textContent = error.message; }
});

window.pixelAccount = {
  available: false,
  async reserve(form, feedback) {
    const submit = form.querySelector('button[type=submit]');
    submit.disabled = true;
    try {
      ({ user: accountUser } = await api('session'));
      if (!accountUser) {
        feedback.textContent = 'После входа вернись к форме и отправь заявку.';
        await openAccount();
        return;
      }
      const fields = Object.fromEntries(new FormData(form));
      const row = await api('bookings', { ...fields, minutes: parseInt(fields.duration, 10) * 60 });
      feedback.textContent = `Заявка №${row.id} сохранена. Статус можно посмотреть в личном кабинете.`;
    } catch (error) { feedback.textContent = error.message; }
    finally { submit.disabled = false; }
  }
};

if (location.protocol !== 'file:' && !location.hostname.endsWith('.github.io')) {
  api('session').then(({ user }) => {
    accountUser = user;
    window.pixelAccount.available = true;
    accountOpen.hidden = false;
  }).catch(() => {});
}

