const HUB_TIMEZONE = document.body.dataset.hubTimezone;
const UNDO_MS = Number(document.body.dataset.undoSeconds) * 1000;
const MAX_CHIPS_PER_DAY = 2;
const FLIGHT_REFRESH_MS = 30000;
const FLIGHT_SCROLL_PX_PER_SECOND = 40;
const WEATHER_REFRESH_MS = 10 * 60000;
// The headlines service caches each feed for 10 minutes, so polling faster gains nothing.
const HEADLINES_REFRESH_MS = 10 * 60000;
const CAMERA_REFRESH_MS = 30000;
const CAMERA_START_MS = 4000;
const TOPIC_LABELS = {
  us_news: 'U.S.',
  world_news: 'World',
  tech: 'Tech',
  science: 'Science',
};

const state = {
  events: [],
  today: '',              // "YYYY-MM-DD" in HUB_TIMEZONE
  month: null,            // { year, month } with month 0-11
  selected: '',           // "YYYY-MM-DD"
  selectedEventId: null,  // uid of the event tapped in the day panel
  headlines: [],
  cameras: null,          // list from /api/cameras, or null when the service can't be reached
  selectedCameraId: null, // id of the camera shown in the remote view
};

// Dates
// Calendar dates are kept as "YYYY-MM-DD" strings and do their math on UTC
// Date objects, so daylight-saving changes never shift a day.
function todayInHub() {
  return new Date().toLocaleDateString('en-CA', { timeZone: HUB_TIMEZONE });
}

function parseDate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

function toISODate(date) {
  return date.toISOString().slice(0, 10);
}

function addDays(date, days) {
  return new Date(date.getTime() + days * 86400000);
}

function formatDate(iso, options) {
  return parseDate(iso).toLocaleDateString('en-US', { ...options, timeZone: 'UTC' });
}

function formatTime(date) {
  return date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' });
}

function eventTimes(e) {
  const [datePart, timePart] = e.start.split('T');
  const [h, min] = timePart.split(':').map(Number);
  const start = parseDate(datePart);
  start.setUTCHours(h, min);
  const end = new Date(start.getTime() + e.durationMinutes * 60000);
  return { start, end };
}

function eventsOn(iso) {
  return state.events.filter(e => e.start.startsWith(iso));
}

function memberClass(e) {
  const first = e.participants?.[0];
  return first ? `member-${first.toLowerCase()}` : '';
}

function selectedEvent() {
  return state.events.find(e => e.uid === state.selectedEventId);
}

// Events API
// Error responses come back as { error: "..." }, which is thrown so the caller can show it.
async function request(url, options) {
  const response = await fetch(url, options);
  const body = await response.json();
  if (!response.ok) throw new Error(body.error);
  return body;
}

async function loadEvents() {
  return request('/api/events');
}

async function createEvent(fields) {
  return request('/api/events', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(fields),
  });
}

async function deleteEvent(uid) {
  await request(`/api/events/${uid}`, { method: 'DELETE' });
}

async function restoreEvent(uid) {
  await request(`/api/events/${uid}/restore`, { method: 'POST' });
}

async function refresh() {
  state.events = await loadEvents();
  renderTodayList();
  if (!document.getElementById('view-calendar').hidden) renderCalendar();
}

// Home view
function renderDateCard() {
  document.getElementById('date-month-year').textContent =
    formatDate(state.today, { month: 'long', year: 'numeric' }).toUpperCase();
  document.getElementById('date-weekday').textContent =
    formatDate(state.today, { weekday: 'long' });
  document.getElementById('date-day').textContent =
    formatDate(state.today, { day: 'numeric' });
}

function renderTodayList() {
  const count = document.getElementById('today-count');
  const list = document.getElementById('today-events');
  list.replaceChildren();

  const todays = eventsOn(state.today);
  count.textContent = `${todays.length} ${todays.length === 1 ? 'event' : 'events'} today`;
  todays.forEach(e => {
    const li = document.createElement('li');
    li.textContent = `${formatTime(eventTimes(e).start)} - ${e.title}`;
    list.appendChild(li);
  });
}

// Flight banner
// Failures show in the banner instead of the error toast, since this polls in the background.
let shownFlights = '';

async function refreshFlights() {
  let flights = null;
  try {
    ({ flights } = await request('/api/flights/overhead'));
  } catch {}
  renderFlights(flights);
}

function renderFlights(flights) {
  // Re-rendering restarts the scroll, so skip it when nothing changed.
  const key = JSON.stringify(flights);
  if (key === shownFlights) return;
  shownFlights = key;

  const list = document.getElementById('flight-list');
  list.classList.remove('scrolling');
  if (flights === null) {
    list.replaceChildren(flightMessage('Flight tracker unavailable'));
    return;
  }
  if (flights.length === 0) {
    list.replaceChildren(flightMessage('No planes in sight right now'));
    return;
  }

  const items = flights.map(flightItem);
  list.replaceChildren(...items);
  if (list.scrollWidth > document.getElementById('flight-ticker').clientWidth) {
    const copies = items.map(item => item.cloneNode(true));
    copies.forEach(copy => copy.setAttribute('aria-hidden', 'true'));
    list.append(...copies);
    list.style.setProperty('--scroll-duration', `${list.scrollWidth / 2 / FLIGHT_SCROLL_PX_PER_SECOND}s`);
    list.classList.add('scrolling');
  }
}

function flightItem(f) {
  const route = document.createElement('span');
  if (f.origin && f.destination) {
    route.append(
      `${f.origin.code} `, textSpan('flight-city', f.origin.city ?? ''),
      ` → ${f.destination.code} `, textSpan('flight-city', f.destination.city ?? ''),
    );
  } else {
    route.append(textSpan('flight-city', 'Route unknown'));
  }

  const li = document.createElement('li');
  li.className = 'flight';
  li.append(
    textSpan('flight-callsign', f.callsign),
    textSpan('flight-type', f.aircraft_type ?? ''),
    route,
  );
  return li;
}

function flightMessage(text) {
  const li = document.createElement('li');
  li.className = 'flight-empty';
  li.textContent = text;
  return li;
}

// Weather card
// Like the flight banner, failures show in the card instead of the error toast.
async function refreshWeather() {
  let weather = null;
  try {
    weather = await request('/api/weather');
  } catch {}
  renderWeather(weather);
}

function renderWeather(w) {
  const show = (id, text) => { document.getElementById(id).textContent = text; };
  if (w === null) {
    show('weather-place', 'Weather unavailable');
    show('weather-temp', '--°');
    show('weather-high-low', '');
    show('weather-precip', '');
    return;
  }
  const degrees = t => `${Math.round(t)}°`;
  show('weather-place', w.city);
  show('weather-temp', degrees(w.temperature));
  show('weather-high-low', `H ${degrees(w.high)}  ·  L ${degrees(w.low)}`);
  show('weather-precip', w.precipitation_probability == null
    ? `${w.precipitation} in precipitation`
    : `${w.precipitation_probability}% chance of precipitation`);
}

// Headlines card
// Like the weather card, failures show in the card instead of the error toast.
async function refreshHeadlines() {
  let result = null;
  try {
    result = await request('/api/headlines');
  } catch {}
  renderHeadlines(result);
}

function renderHeadlines(result) {
  const updated = document.getElementById('headlines-updated');
  const list = document.getElementById('headline-list');

  if (result === null) {
    // Keep showing the last headlines that loaded, if any.
    updated.textContent = state.headlines.length
      ? 'Headlines unavailable · showing earlier stories'
      : 'Headlines unavailable';
    if (!state.headlines.length) list.replaceChildren();
    return;
  }

  state.headlines = result.headlines;
  const time = new Date().toLocaleTimeString('en-US', {
    hour: 'numeric', minute: '2-digit', timeZone: HUB_TIMEZONE,
  });
  const missing = result.failed.map(topicLabel);
  updated.textContent = missing.length
    ? `Updated ${time} · ${missing.join(', ')} unavailable`
    : `Updated ${time}`;

  if (result.headlines.length === 0) {
    list.replaceChildren(emptyItem('No headlines right now'));
    return;
  }
  list.replaceChildren(...result.headlines.map((h, index) => {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'headline';
    item.dataset.index = index;
    item.append(
      textSpan('headline-title', h.title),
      textSpan('headline-meta', headlineMeta(h)),
    );
    const li = document.createElement('li');
    li.appendChild(item);
    return li;
  }));
  fitHeadlines();
}

// The card fills the rest of the screen, so show as many headlines as fit in it.
function fitHeadlines() {
  const card = document.getElementById('headlines-card');
  const items = [...document.getElementById('headline-list').children];
  items.forEach(li => { li.hidden = false; });
  for (const li of items.reverse()) {
    if (card.scrollHeight <= card.clientHeight) break;
    li.hidden = true;
  }
}

window.addEventListener('resize', fitHeadlines);

function topicLabel(topic) {
  return TOPIC_LABELS[topic] ?? topic;
}

function headlineMeta(h) {
  return [h.source, topicLabel(h.topic), timeAgo(h.published)].filter(Boolean).join(' · ');
}

function timeAgo(iso) {
  if (!iso) return '';
  const minutes = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: HUB_TIMEZONE });
}

const headlineDialog = document.getElementById('dlg-headline');

function openHeadlineDialog(h) {
  document.getElementById('headline-detail-meta').textContent = headlineMeta(h);
  document.getElementById('dlg-headline-title').textContent = h.title;
  document.getElementById('headline-detail-summary').textContent = h.summary || 'No summary available.';
  const link = document.getElementById('headline-detail-link');
  link.href = h.link;
  link.hidden = !h.link;
  headlineDialog.showModal();
}

document.getElementById('headline-list').addEventListener('click', event => {
  const item = event.target.closest('.headline');
  if (item) openHeadlineDialog(state.headlines[item.dataset.index]);
});
document.getElementById('btn-headline-close').addEventListener('click', () => headlineDialog.close());

// Cameras
// Failures show in the cameras card and remote view instead of the error toast.
async function refreshCameras() {
  try {
    state.cameras = await request('/api/cameras');
  } catch {
    state.cameras = null;
  }
  renderCameraSummary();
  renderPlayers();
  if (!document.getElementById('view-cameras').hidden) renderRemoteView();
}

function onlineCount() {
  return state.cameras.filter(c => c.online).length;
}

function cameraStatus(camera) {
  return camera.online ? 'Streaming' : 'Not streaming';
}

function renderCameraSummary() {
  const status = document.getElementById('cameras-status');
  const list = document.getElementById('camera-summary');
  document.getElementById('btn-open-cameras').disabled = !state.cameras?.length;

  if (state.cameras === null) {
    status.textContent = 'Remote view unavailable';
    list.replaceChildren();
    return;
  }
  if (state.cameras.length === 0) {
    status.textContent = 'No cameras set up';
    list.replaceChildren();
    return;
  }
  status.textContent = `${state.cameras.length} ${state.cameras.length === 1 ? 'camera' : 'cameras'} · ` +
    `${onlineCount()} streaming`;
  list.replaceChildren(...state.cameras.map(c => {
    const li = document.createElement('li');
    li.className = `camera-summary-item ${c.online ? 'is-online' : ''}`;
    li.append(textSpan('camera-name', c.name), textSpan('camera-state', cameraStatus(c)));
    return li;
  }));
}

function selectedCamera() {
  return state.cameras?.find(c => c.id === state.selectedCameraId);
}

function renderRemoteView() {
  document.getElementById('cameras-header-date').textContent =
    formatDate(state.today, { weekday: 'long', month: 'long', day: 'numeric' });

  if (!selectedCamera()) state.selectedCameraId = state.cameras?.[0]?.id ?? null;
  renderCameraList();
  renderViewer();
}

function renderCameraList() {
  const list = document.getElementById('camera-list');
  if (!state.cameras?.length) {
    list.replaceChildren(emptyItem(state.cameras === null ? 'Remote view unavailable' : 'No cameras set up'));
    return;
  }
  list.replaceChildren(...state.cameras.map(c => {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = `camera-item ${c.online ? 'is-online' : ''}`;
    item.dataset.id = c.id;
    item.setAttribute('aria-pressed', c.id === state.selectedCameraId);
    item.append(textSpan('camera-name', c.name), textSpan('camera-state', cameraStatus(c)));
    const li = document.createElement('li');
    li.appendChild(item);
    return li;
  }));
}

// Every camera keeps a player connected for as long as the hub is open, even
// while the remote view is closed. MediaMTX keeps an on-demand camera running
// while it has a viewer, so the remote view opens on a stream that is already playing.
function renderPlayers() {
  // Keep the players when the service can't be reached: MediaMTX may still be serving them.
  if (state.cameras === null) return;

  const frame = document.getElementById('viewer-frame');
  const ids = new Set(state.cameras.map(c => c.id));
  frame.querySelectorAll('iframe').forEach(player => {
    if (!ids.has(player.dataset.id)) player.remove();
  });

  const missing = state.cameras.filter(c => !cameraPlayer(c.id));
  missing.forEach(c => frame.appendChild(createPlayer(c)));
  // Pick up the new status once the cameras have had a moment to start.
  if (missing.length) setTimeout(refreshCameras, CAMERA_START_MS);
}

function cameraPlayer(id) {
  return document.querySelector(`#viewer-frame iframe[data-id="${CSS.escape(id)}"]`);
}

function createPlayer(camera) {
  const player = document.createElement('iframe');
  player.dataset.id = camera.id;
  player.title = `${camera.name} live view`;
  player.src = camera.webrtc_url;
  player.allow = 'autoplay; fullscreen; picture-in-picture';
  player.hidden = camera.id !== state.selectedCameraId;
  return player;
}

// Shows the selected camera's player. The players stay connected, so switching
// cameras or refreshing the status never restarts a stream.
function renderViewer() {
  const camera = selectedCamera();
  const message = document.getElementById('viewer-message');

  document.getElementById('viewer-title').textContent = camera?.name ?? 'No camera';
  document.getElementById('viewer-status').textContent = camera ? cameraStatus(camera) : '';
  document.getElementById('viewer-status').classList.toggle('is-online', Boolean(camera?.online));
  document.querySelectorAll('#viewer-frame iframe').forEach(player => {
    player.hidden = player.dataset.id !== camera?.id;
  });

  if (!camera) {
    message.textContent = state.cameras === null
      ? 'The remote view service is unavailable. Check that it and MediaMTX are running.'
      : 'No cameras are set up.';
    message.hidden = false;
    return;
  }

  message.hidden = true;
}

// Reconnects the selected camera's player, for when its stream is stuck.
function reloadPlayer() {
  const camera = selectedCamera();
  const player = camera && cameraPlayer(camera.id);
  if (!player) return;
  player.replaceWith(createPlayer(camera));
  setTimeout(refreshCameras, CAMERA_START_MS);
}

// Like the calendar, the remote view is a layer on top of the home view.
function openCameras() {
  renderRemoteView();
  document.getElementById('view-home').inert = true;
  document.getElementById('view-cameras').hidden = false;
}

// The players stay connected after closing, so the cameras keep streaming.
function closeCameras() {
  document.getElementById('view-cameras').hidden = true;
  document.getElementById('view-home').inert = false;
}

document.getElementById('btn-open-cameras').addEventListener('click', openCameras);
document.getElementById('btn-cameras-home').addEventListener('click', closeCameras);
document.getElementById('btn-refresh-cameras').addEventListener('click', async () => {
  await refreshCameras();
  reloadPlayer();
});
document.getElementById('camera-list').addEventListener('click', event => {
  const item = event.target.closest('.camera-item');
  if (!item) return;
  state.selectedCameraId = item.dataset.id;
  renderCameraList();
  renderViewer();
});

// Calendar view
function renderCalendar() {
  document.getElementById('calendar-header-date').textContent =
    formatDate(state.today, { weekday: 'long', month: 'long', day: 'numeric' });
  renderMonthGrid();
  renderDayPanel();
}

function renderMonthGrid() {
  const { year, month } = state.month;
  const first = new Date(Date.UTC(year, month, 1));
  const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const weeks = Math.ceil((first.getUTCDay() + daysInMonth) / 7);
  const gridStart = addDays(first, -first.getUTCDay());

  document.getElementById('month-title').textContent =
    first.toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });

  const cells = [];
  for (let i = 0; i < weeks * 7; i++) {
    const date = addDays(gridStart, i);
    const iso = toISODate(date);
    const dayEvents = eventsOn(iso);

    const cell = document.createElement('button');
    cell.type = 'button';
    cell.className = 'day-cell';
    cell.dataset.date = iso;
    cell.classList.toggle('outside-month', date.getUTCMonth() !== month);
    cell.classList.toggle('is-today', iso === state.today);
    cell.classList.toggle('is-selected', iso === state.selected);
    cell.setAttribute('aria-pressed', iso === state.selected);
    cell.setAttribute('aria-label',
      `${formatDate(iso, { weekday: 'long', month: 'long', day: 'numeric' })}, ` +
      `${dayEvents.length} ${dayEvents.length === 1 ? 'event' : 'events'}`);

    const number = document.createElement('span');
    number.className = 'day-number';
    number.textContent = date.getUTCDate();
    cell.appendChild(number);

    dayEvents.slice(0, MAX_CHIPS_PER_DAY).forEach(e => {
      const chip = document.createElement('span');
      chip.className = `event-chip ${memberClass(e)}`;
      chip.textContent = `${e.title} · ${e.participants.join(', ')}`;
      cell.appendChild(chip);
    });
    if (dayEvents.length > MAX_CHIPS_PER_DAY) {
      const more = document.createElement('span');
      more.className = 'more-events';
      more.textContent = `+${dayEvents.length - MAX_CHIPS_PER_DAY} more`;
      cell.appendChild(more);
    }

    cells.push(cell);
  }
  document.getElementById('month-grid').replaceChildren(...cells);
}

function renderDayPanel() {
  document.getElementById('selected-date').textContent =
    formatDate(state.selected, { weekday: 'long', month: 'long', day: 'numeric' });

  const list = document.getElementById('day-events');
  list.replaceChildren();

  const dayEvents = eventsOn(state.selected);
  if (!dayEvents.some(e => e.uid === state.selectedEventId)) {
    state.selectedEventId = null;
  }
  document.getElementById('btn-delete-event').disabled = state.selectedEventId === null;

  if (dayEvents.length === 0) {
    list.appendChild(emptyItem('No events'));
    return;
  }

  dayEvents.forEach(e => {
    const { start, end } = eventTimes(e);
    const item = document.createElement('button');
    item.type = 'button';
    item.className = `day-event ${memberClass(e)}`;
    item.dataset.uid = e.uid;
    item.setAttribute('aria-pressed', e.uid === state.selectedEventId);
    item.append(
      textSpan('day-event-time', `${formatTime(start)} – ${formatTime(end)}`),
      textSpan('day-event-title', e.title),
      textSpan('day-event-location', e.location),
      textSpan('day-event-participants', e.participants.join(', ')),
    );
    const li = document.createElement('li');
    li.appendChild(item);
    list.appendChild(li);
  });
}

function textSpan(className, text) {
  const span = document.createElement('span');
  span.className = className;
  span.textContent = text;
  return span;
}

function emptyItem(text) {
  const li = document.createElement('li');
  li.className = 'day-empty';
  li.textContent = text;
  return li;
}

function selectDate(iso) {
  const date = parseDate(iso);
  state.selected = iso;
  state.month = { year: date.getUTCFullYear(), month: date.getUTCMonth() };
  renderCalendar();
}

function shiftMonth(delta) {
  const { year, month } = state.month;
  const shifted = new Date(Date.UTC(year, month + delta, 1));
  state.month = { year: shifted.getUTCFullYear(), month: shifted.getUTCMonth() };
  renderMonthGrid();
}

// The calendar is a layer on top of the home view. Home stays rendered
// underneath so closing the calendar shows it instantly.
function openCalendar() {
  selectDate(state.today);
  document.getElementById('view-home').inert = true;
  document.getElementById('view-calendar').hidden = false;
}

function closeCalendar() {
  document.getElementById('view-calendar').hidden = true;
  document.getElementById('view-home').inert = false;
}

document.getElementById('btn-open-calendar').addEventListener('click', openCalendar);
document.getElementById('btn-back-home').addEventListener('click', closeCalendar);
document.getElementById('btn-today').addEventListener('click', () => selectDate(state.today));
document.getElementById('btn-prev-month').addEventListener('click', () => shiftMonth(-1));
document.getElementById('btn-next-month').addEventListener('click', () => shiftMonth(1));
document.getElementById('month-grid').addEventListener('click', event => {
  const cell = event.target.closest('.day-cell');
  if (cell) selectDate(cell.dataset.date);
});
document.getElementById('day-events').addEventListener('click', event => {
  const item = event.target.closest('.day-event');
  if (!item) return;
  state.selectedEventId = item.dataset.uid === state.selectedEventId ? null : item.dataset.uid;
  renderDayPanel();
});

// Add event dialog
const addDialog = document.getElementById('dlg-add');
const addForm = document.getElementById('form-add');

// Safari shows grey example times in empty time fields that look filled in but
// aren't, so the dialog always opens with real start and end times.
function openAddDialog() {
  addForm.reset();
  addForm.elements.date.value = state.selected;
  addForm.elements.startTime.value = defaultStartTime();
  addForm.elements.endTime.value = addMinutes(addForm.elements.startTime.value, 60);
  checkEndAfterStart();
  addDialog.showModal();
}

// The next whole hour for today, 9:00 AM for any other day.
function defaultStartTime() {
  if (state.selected !== state.today) return '09:00';
  const hour = Number(new Intl.DateTimeFormat('en-US', {
    hour: 'numeric', hourCycle: 'h23', timeZone: HUB_TIMEZONE,
  }).format(new Date()));
  return `${String(Math.min(hour + 1, 23)).padStart(2, '0')}:00`;
}

// Adds minutes to an "HH:MM" time, stopping at 11:59 PM.
function addMinutes(time, minutes) {
  const [h, m] = time.split(':').map(Number);
  const total = Math.min(h * 60 + m + minutes, 23 * 60 + 59);
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

// Moving the start past the end pushes the end out to one hour after it.
function keepEndAfterStart() {
  const { startTime, endTime } = addForm.elements;
  if (startTime.value && endTime.value <= startTime.value) {
    endTime.value = addMinutes(startTime.value, 60);
  }
}

function checkEndAfterStart() {
  const { startTime, endTime } = addForm.elements;
  const valid = !startTime.value || !endTime.value || endTime.value > startTime.value;
  endTime.setCustomValidity(valid ? '' : 'End time must be after the start time.');
}

for (const type of ['input', 'change']) {
  addForm.elements.startTime.addEventListener(type, keepEndAfterStart);
  addForm.elements.startTime.addEventListener(type, checkEndAfterStart);
  addForm.elements.endTime.addEventListener(type, checkEndAfterStart);
}
document.getElementById('btn-add-save').addEventListener('click', checkEndAfterStart);
document.getElementById('btn-add-event').addEventListener('click', openAddDialog);
document.getElementById('btn-add-cancel').addEventListener('click', () => addDialog.close());

addForm.addEventListener('submit', async event => {
  event.preventDefault();
  const data = new FormData(addForm);
  const saveButton = document.getElementById('btn-add-save');
  saveButton.disabled = true;

  let created;
  try {
    created = await createEvent({
      title: data.get('title'),
      date: data.get('date'),
      startTime: data.get('startTime'),
      endTime: data.get('endTime'),
      participants: data.getAll('participants'),
      location: data.get('location'),
      description: data.get('description'),
    });
  } finally {
    saveButton.disabled = false;
    addDialog.close();
  }

  await refresh();
  selectDate(created.start.slice(0, 10));
});

// Delete event dialog
const deleteDialog = document.getElementById('dlg-delete');

function openDeleteDialog() {
  const e = selectedEvent();
  const { start, end } = eventTimes(e);
  const day = formatDate(e.start.slice(0, 10), { weekday: 'long', month: 'long', day: 'numeric' });

  document.getElementById('delete-event-card').className = memberClass(e);
  document.getElementById('delete-event-title').textContent = e.title;
  document.getElementById('delete-event-when').textContent =
    `${day} · ${formatTime(start)} – ${formatTime(end)}`;
  document.getElementById('delete-event-participants').textContent = e.participants.join(', ');
  document.getElementById('delete-event-location').textContent = e.location;
  deleteDialog.showModal();
}

document.getElementById('btn-delete-event').addEventListener('click', openDeleteDialog);
document.getElementById('btn-delete-cancel').addEventListener('click', () => deleteDialog.close());

document.getElementById('btn-delete-confirm').addEventListener('click', async () => {
  const e = selectedEvent();
  deleteDialog.close();
  await deleteEvent(e.uid);
  showUndoToast(e);
  state.selectedEventId = null;
  await refresh();
});

// Undo toast
const toast = document.getElementById('toast');
let toastTimer = null;

function showUndoToast(e) {
  const undo = document.createElement('button');
  undo.type = 'button';
  undo.textContent = 'Undo';
  undo.addEventListener('click', async () => {
    hideToast();
    await restoreEvent(e.uid);
    state.selectedEventId = e.uid;
    await refresh();
  });

  toast.replaceChildren(textSpan('toast-message', `Deleted “${e.title}”`), undo);
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, UNDO_MS);
}

function showErrorToast(message) {
  toast.replaceChildren(textSpan('toast-message', `Error: ${message}`));
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, UNDO_MS);
}

// Any failed request that isn't handled elsewhere ends up here.
window.addEventListener('unhandledrejection', event => {
  showErrorToast(event.reason?.message || 'Something went wrong');
});

function hideToast() {
  clearTimeout(toastTimer);
  toast.hidden = true;
  toast.replaceChildren();
}

// Startup
async function start() {
  state.today = todayInHub();
  state.selected = state.today;
  renderDateCard();

  refreshFlights();
  setInterval(refreshFlights, FLIGHT_REFRESH_MS);
  refreshWeather();
  setInterval(refreshWeather, WEATHER_REFRESH_MS);
  refreshHeadlines();
  setInterval(refreshHeadlines, HEADLINES_REFRESH_MS);
  refreshCameras();
  setInterval(refreshCameras, CAMERA_REFRESH_MS);

  await refresh();
}

start();
