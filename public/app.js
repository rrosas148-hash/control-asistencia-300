// Control de Asistencia — frontend (versión completa, con servidor).
// Los datos viven en el SERVIDOR, no en este teléfono. El token de sesión
// es lo único que se guarda localmente; al cerrar sesión se borra.
const $ = id => document.getElementById(id);
const state = { token: localStorage.getItem('ca_token') || '', role: '', employee: null, worksites: [], employees: [], geo: null, watching: null, watchId: null, editingEmployeeId: null, editingWorksiteId: null };
const inApp = window.self !== window.top;
const isIOS = /iPhone|iPad|iPod/i.test(navigator.userAgent);
const isAndroid = /Android/i.test(navigator.userAgent);

function headers() { return { 'Content-Type': 'application/json', Authorization: `Bearer ${state.token}` }; }
async function api(path, opts = {}) {
  const r = await fetch(path, { ...opts, headers: { ...headers(), ...(opts.headers || {}) } });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `Error ${r.status}`);
  return data;
}
function show(el, on) { el.classList.toggle('hidden', !on); }
function errBox(el, msg) { el.textContent = msg; show(el, true); }
function fmtClock() { $('clock').textContent = new Date().toLocaleTimeString('es-MX', { timeZone: 'America/Mexico_City', hour: '2-digit', minute: '2-digit', second: '2-digit' }); }
setInterval(fmtClock, 1000); fmtClock();

// ---------- Permiso de ubicación: nunca se pide solo al abrir ----------
const PERM_CASES = {
  whatsapp: { label: 'WhatsApp', steps: '1) Copia el link de la página.\n2) Ábrelo directo en Safari (iPhone) o Chrome (Android), no desde WhatsApp.\n3) Toca «Obtener mi ubicación» y acepta el permiso.' },
  app: { label: 'Dentro de una app', steps: 'Estás dentro de otra app y su navegador interno bloquea el GPS.\n1) Toca los 3 puntos o Compartir.\n2) Elige «Abrir en Safari» o «Abrir en Chrome».\n3) Vuelve a tocar «Obtener mi ubicación».' },
  iphone: { label: 'iPhone', steps: '1) Ajustes → Privacidad y seguridad → Localización → debe estar activado.\n2) En la misma lista busca Safari (o el navegador que uses) → «Al usar la app» y activa «Ubicación precisa».\n3) Vuelve aquí y toca «Ya lo activé, volver a intentarlo».' },
  android: { label: 'Android', steps: '1) Ajustes → Ubicación → activada.\n2) Ajustes → Apps → Chrome → Permisos → Ubicación → Permitir.\n3) Vuelve aquí y toca «Ya lo activé, volver a intentarlo».' },
  otro: { label: 'Otro navegador', steps: '1) Toca el candado junto a la dirección del sitio.\n2) Permisos del sitio → Ubicación → Permitir.\n3) Recarga la página y toca «Obtener mi ubicación».' },
};
let permCase = inApp ? 'app' : (isIOS ? 'iphone' : (isAndroid ? 'android' : 'otro'));
function renderPermChips() {
  $('perm-chips').innerHTML = Object.entries(PERM_CASES).map(([k, v]) =>
    `<button type="button" data-case="${k}" class="${k === permCase ? 'active' : ''}">${v.label}</button>`).join('');
  $('perm-chips').querySelectorAll('button').forEach(b => b.onclick = () => { permCase = b.dataset.case; renderPermChips(); $('perm-steps').innerText = PERM_CASES[permCase].steps; });
  $('perm-steps').innerText = PERM_CASES[permCase].steps;
}
function showPermPanel(stateText) {
  $('perm-state').textContent = stateText;
  renderPermChips();
  show($('perm-panel'), true);
}
async function checkPermission() {
  try {
    if (!navigator.permissions) return;
    const p = await navigator.permissions.query({ name: 'geolocation' });
    if (p.state === 'granted') { await requestGps(false); }
    else if (p.state === 'denied') showPermPanel('denegado');
    p.onchange = () => { if (p.state === 'granted') requestGps(false); if (p.state === 'denied') showPermPanel('denegado'); };
  } catch { /* Safari / navegadores internos lanzan error: no pasa nada, se pide por botón */ }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkPermission(); });
window.addEventListener('focus', checkPermission);

function setGeo(lat, lng, source, accuracy) {
  state.geo = { lat, lng, source, accuracy: accuracy ?? null };
  $('gps-status').textContent = `Ubicación ${source === 'manual' ? 'manual' : 'GPS'} lista: ${lat.toFixed(5)}, ${lng.toFixed(5)}${accuracy ? ` (precisión ${Math.round(accuracy)} m)` : ''}`;
  $('m-lat').value = lat; $('m-lng').value = lng;
  $('btn-punch').disabled = false;
  show($('perm-panel'), false);
}
function gpsError(err) {
  const msg = err && err.code === 1 ? 'denegado' : (err && err.code === 3 ? 'tardó demasiado' : 'sin señal');
  $('gps-status').textContent = `GPS ${msg}. Puedes usar la captura manual de abajo, siempre visible.`;
  showPermPanel(msg);
}
function requestGps(highAccuracy = true) {
  return new Promise(resolve => {
    if (!navigator.geolocation) { $('gps-status').textContent = 'Este navegador no tiene geolocalización. Usa la captura manual.'; showPermPanel('no disponible'); return resolve(false); }
    let done = false;
    const timer = setTimeout(() => { if (!done) { done = true; gpsError({ code: 3 }); resolve(false); } }, 12000);
    navigator.geolocation.getCurrentPosition(
      pos => { if (done) return; done = true; clearTimeout(timer); setGeo(pos.coords.latitude, pos.coords.longitude, 'gps', pos.coords.accuracy); resolve(true); },
      e => { if (done) return; done = true; clearTimeout(timer); gpsError(e); resolve(false); },
      { enableHighAccuracy: highAccuracy, timeout: 10000, maximumAge: 120000 },
    );
  });
}
$('btn-gps').onclick = () => requestGps(true);
$('btn-perm-retry').onclick = () => requestGps(true);
$('btn-perm-check').onclick = () => checkPermission();
$('btn-auto').onclick = () => {
  if (state.watchId != null) {
    navigator.geolocation.clearWatch(state.watchId); state.watchId = null;
    $('btn-auto').textContent = 'Actualizar automáticamente'; return;
  }
  if (!navigator.geolocation) { $('gps-status').textContent = 'Sin geolocalización en este navegador. Usa la captura manual.'; return; }
  $('btn-auto').textContent = 'Detener actualización automática';
  $('gps-status').textContent = 'Actualización automática activa: esperando ubicación…';
  state.watchId = navigator.geolocation.watchPosition(
    pos => setGeo(pos.coords.latitude, pos.coords.longitude, 'gps', pos.coords.accuracy),
    e => gpsError(e),
    { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 },
  );
};

// Botones +/− para el signo menos (el teclado decimal del iPhone no trae «-»).
document.querySelectorAll('.signbtn').forEach(b => b.onclick = () => {
  const inp = $(b.dataset.target);
  const v = (inp.value || '').trim();
  inp.value = v.startsWith('-') ? v.slice(1) : (v ? `-${v}` : '-');
});
$('btn-manual').onclick = () => {
  const lat = Number($('m-lat').value), lng = Number($('m-lng').value);
  if (Number.isNaN(lat) || Number.isNaN(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    $('manual-status').textContent = 'Coordenadas inválidas. Latitud -90 a 90, longitud -180 a 180.';
    return;
  }
  setGeo(lat, lng, 'manual', null);
  $('manual-status').textContent = `Ubicación manual lista: ${lat}, ${lng}. Se guardará marcada como manual.`;
};

// ---------- Ligas separadas: /checar solo trabajador, /admin solo administrador ----------
// /checar, /trabajador, ?modo=checar o ?modo=trabajador -> solo checar
// /admin, /administrador, ?modo=admin -> solo administrador
// / (raíz) -> las dos, como antes
const _path = window.location.pathname.replace(/\/$/, '') || '/';
const _modo = new URLSearchParams(window.location.search).get('modo');
const LINK_MODE = (_path === '/checar' || _path === '/trabajador' || _modo === 'checar' || _modo === 'trabajador' || _modo === 'worker') ? 'worker'
  : (_path === '/admin' || _path === '/administrador' || _modo === 'admin' || _modo === 'administrador') ? 'admin' : 'both';

// ---------- Login ----------
let loginMode = LINK_MODE === 'admin' ? 'admin' : 'worker';
function applyLinkMode() {
  if (LINK_MODE === 'worker') {
    show($('login-tabs'), false);
    show($('login-worker'), true); show($('login-admin'), false);
    $('login-mode-note').textContent = 'Liga para checar entrada y salida. Solo necesitas tu número de empleado y tu PIN.';
  } else if (LINK_MODE === 'admin') {
    show($('login-tabs'), false);
    show($('login-worker'), false); show($('login-admin'), true);
    $('login-mode-note').textContent = 'Liga del administrador. Solo con tu PIN de administrador.';
  } else {
    show($('login-tabs'), true);
    $('login-mode-note').textContent = '';
  }
  showLogin(loginMode);
}
applyLinkMode();
function showLogin(mode) {
  loginMode = mode;
  $('tab-login-worker').classList.toggle('active', mode === 'worker');
  $('tab-login-admin').classList.toggle('active', mode === 'admin');
  show($('login-worker'), mode === 'worker');
  show($('login-admin'), mode === 'admin');
}
$('tab-login-worker').onclick = () => showLogin('worker');
$('tab-login-admin').onclick = () => showLogin('admin');

async function refreshAuthStatus() {
  try { const s = await fetch('/api/auth/status').then(r => r.json()); show($('btn-setup-admin'), !s.hasAdmin); }
  catch { /* sin conexión al servidor */ }
}
refreshAuthStatus();

function saveToken(token) { state.token = token; localStorage.setItem('ca_token', token); }
async function doLogin() {
  show($('login-error'), false);
  try {
    if (loginMode === 'worker') {
      const d = await api('/api/auth/login-worker', { method: 'POST', body: JSON.stringify({ numero: $('w-numero').value.trim(), pin: $('w-pin').value.trim() }) });
      saveToken(d.token); state.role = 'worker'; state.employee = d.employee;
    } else {
      const d = await api('/api/auth/login-admin', { method: 'POST', body: JSON.stringify({ pin: $('a-pin').value.trim() }) });
      saveToken(d.token); state.role = 'admin';
    }
    enterApp();
  } catch (e) { errBox($('login-error'), e.message); }
}
$('btn-login-worker').onclick = doLogin;
$('btn-login-admin').onclick = doLogin;
$('btn-setup-admin').onclick = async () => {
  show($('login-error'), false);
  try {
    const d = await api('/api/auth/setup-admin', { method: 'POST', body: JSON.stringify({ pin: $('a-pin').value.trim() }) });
    saveToken(d.token); state.role = 'admin'; enterApp();
  } catch (e) { errBox($('login-error'), e.message); }
};
$('btn-logout').onclick = async () => {
  try { await api('/api/auth/logout', { method: 'POST' }); } catch {}
  state.token = ''; localStorage.removeItem('ca_token');
  show($('screen-app'), false); show($('screen-login'), true);
};

// ---------- App / pestañas ----------
const TABS_ADMIN = [['checar', 'Checar'], ['personal', 'Personal'], ['hoy', 'Hoy'], ['historial', 'Historial'], ['centros', 'Centros'], ['reporte', 'Reporte']];
const TABS_WORKER = [['checar', 'Checar']];
function enterApp() {
  show($('screen-login'), false); show($('screen-app'), true);
  const tabs = state.role === 'admin' ? TABS_ADMIN : TABS_WORKER;
  $('tabs').innerHTML = tabs.map(([id, label]) => `<button type="button" data-tab="${id}" class="${id === 'checar' ? 'active' : ''}">${label}</button>`).join('');
  $('tabs').querySelectorAll('button').forEach(b => b.onclick = () => showTab(b.dataset.tab));
  if (state.role === 'admin') {
    $('who-name').textContent = 'Administrador';
    $('who-detail').textContent = 'Puedes crear personal y centros, y monitorear horarios.';
  } else {
    $('who-name').textContent = state.employee.nombre;
    $('who-detail').textContent = `Núm. ${state.employee.numero} · ${state.employee.puesto || ''} · Centros: ${(state.employee.worksites || []).map(w => w.name).join(', ') || 'Centro General'}`;
    $('btn-punch').textContent = 'Registrar entrada';
  }
  showTab('checar');
  if (state.role === 'admin') loadAdminData();
  checkPermission();
}
function showTab(id) {
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === id));
  ['checar', 'personal', 'hoy', 'historial', 'centros', 'reporte'].forEach(t => show($(`tab-${t}`), t === id));
  if (id === 'hoy') loadToday();
  if (id === 'historial') loadHistory();
  if (id === 'reporte') loadReport();
}
$('p-tipo').onchange = e => { $('btn-punch').textContent = `Registrar ${e.target.selectedOptions[0].text.toLowerCase()}`; };
$('btn-punch').onclick = async () => {
  if (!state.geo) { $('punch-result').innerHTML = '<div class="alert">Falta la ubicación. Toca «Obtener mi ubicación» o usa la captura manual.</div>'; show($('punch-result'), true); return; }
  try {
    const body = { tipo: $('p-tipo').value, lat: state.geo.lat, lng: state.geo.lng, accuracy: state.geo.accuracy, locationSource: state.geo.source };
    if (state.role === 'admin') {
      $('punch-result').innerHTML = '<div class="warnbox">El administrador no checa desde aquí: entra como trabajador con su número y PIN para registrar su entrada o salida.</div>';
      show($('punch-result'), true); return;
    }
    const d = await api('/api/punches', { method: 'POST', body: JSON.stringify(body) });
    $('punch-result').innerHTML = `<div class="okbox"><b>Registrado: ${d.tipo || $('p-tipo').value} ${d.horaLocal}</b><br>Centro: ${d.centro || '—'} · Distancia: ${d.distanciaM ?? '—'} m · ${d.dentro ? 'Dentro de zona' : 'Fuera de zona'}${d.fueraAsignacion ? ' · <b>Fuera de asignación</b>' : ''}<br>Ubicación: ${d.locationSource === 'manual' ? 'manual' : 'GPS'}</div>`;
    show($('punch-result'), true);
  } catch (e) {
    $('punch-result').innerHTML = `<div class="alert">${e.message}</div>`;
    show($('punch-result'), true);
  }
};

// ---------- Admin ----------
async function loadAdminData() {
  try {
    state.worksites = await api('/api/worksites');
    state.employees = await api('/api/employees');
    renderWorksites(); renderEmployees(); renderWorksiteCheckboxes();
  } catch (e) { console.error(e); }
}
function worksiteOptions(selected = []) {
  return state.worksites.map(w => `<label><input type="checkbox" value="${w.id}" ${selected.includes(w.id) ? 'checked' : ''}> ${w.name} (${w.radius_m} m${w.active ? '' : ', inactivo'})</label>`).join('');
}
function renderWorksiteCheckboxes() { $('e-centros').innerHTML = worksiteOptions(); }
function renderWorksites() {
  $('centros-rows').innerHTML = state.worksites.map(w =>
    `<tr><td><b>${w.name}</b>${w.is_general ? ' <span class="badge ok">General</span>' : ''}<br><span class="muted small">${w.address || ''} · ${w.lat ?? '—'}, ${w.lng ?? '—'}</span></td><td>${w.radius_m} m</td><td>${w.active ? 'Sí' : 'No'}</td><td>${w.empleados ?? 0}</td><td><button type="button" class="secondary" style="width:auto;padding:8px 10px" onclick="editWorksite(${w.id})">Editar</button></td></tr>`).join('');
}
function renderEmployees() {
  const q = ($('emp-search').value || '').toLowerCase();
  const dept = $('emp-dept').value;
  const depts = [...new Set(state.employees.map(e => e.departamento).filter(Boolean))];
  $('emp-dept').innerHTML = '<option value="">Todos</option>' + depts.map(d => `<option ${d === dept ? 'selected' : ''}>${d}</option>`).join('');
  $('emp-rows').innerHTML = state.employees
    .filter(e => (!q || e.nombre.toLowerCase().includes(q) || e.numero.includes(q)) && (!dept || e.departamento === dept))
    .map(e => `<tr><td>${e.numero}</td><td><b>${e.nombre}</b></td><td>${e.puesto || ''}</td><td>${e.departamento || ''}</td><td>${(e.worksites || []).map(w => w.name).join(', ') || '—'}</td><td><button type="button" class="secondary" style="width:auto;padding:8px 10px" onclick="editEmployee(${e.id})">Editar</button></td></tr>`).join('');
}
$('emp-search').oninput = renderEmployees;
$('emp-dept').onchange = renderEmployees;
// Editar trabajador: llena el formulario de arriba con sus datos actuales.
// Se puede cambiar número, nombre, puesto, departamento, teléfono, PIN, activo y centros.
// El PIN es opcional al editar: vacío = no cambia.
function clearEmployeeForm() {
  state.editingEmployeeId = null;
  $('emp-form-title').textContent = 'Alta individual';
  $('emp-editing').textContent = ''; show($('emp-editing'), false);
  $('btn-add-employee').textContent = 'Dar de alta';
  show($('btn-cancel-edit-employee'), false);
  $('e-numero').value = ''; $('e-nombre').value = ''; $('e-puesto').value = ''; $('e-departamento').value = ''; $('e-telefono').value = ''; $('e-pin').value = ''; $('e-activo').checked = true;
  renderWorksiteCheckboxes();
}
window.editEmployee = id => {
  const e = state.employees.find(x => x.id === id);
  if (!e) return;
  state.editingEmployeeId = id;
  $('emp-form-title').textContent = 'Editar trabajador';
  $('emp-editing').textContent = `Editando a ${e.nombre} (${e.numero}). Cambia lo que necesites y dale en Guardar cambios. El PIN vacío no cambia.`;
  show($('emp-editing'), true);
  $('btn-add-employee').textContent = 'Guardar cambios';
  show($('btn-cancel-edit-employee'), true);
  $('e-numero').value = e.numero || ''; $('e-nombre').value = e.nombre || ''; $('e-puesto').value = e.puesto || ''; $('e-departamento').value = e.departamento || ''; $('e-telefono').value = e.telefono || ''; $('e-pin').value = ''; $('e-activo').checked = e.activo !== false;
  $('e-centros').innerHTML = worksiteOptions((e.worksites || []).map(w => w.id));
  document.getElementById('tab-personal').scrollIntoView({ behavior: 'smooth' });
  $('e-nombre').focus();
};
$('btn-cancel-edit-employee').onclick = clearEmployeeForm;
$('btn-add-employee').onclick = async () => {
  try {
    const siteIds = [...document.querySelectorAll('#e-centros input:checked')].map(i => Number(i.value));
    const body = { numero: $('e-numero').value.trim(), nombre: $('e-nombre').value.trim(), puesto: $('e-puesto').value.trim(), departamento: $('e-departamento').value.trim(), telefono: $('e-telefono').value.trim(), pin: $('e-pin').value.trim(), activo: $('e-activo').checked, worksiteIds: siteIds };
    if (state.editingEmployeeId) {
      if (!body.pin) delete body.pin; // vacío = no cambiar PIN
      await api(`/api/employees/${state.editingEmployeeId}`, { method: 'PUT', body: JSON.stringify(body) });
      clearEmployeeForm(); await loadAdminData(); alert('Trabajador actualizado.');
    } else {
      await api('/api/employees', { method: 'POST', body: JSON.stringify(body) });
      clearEmployeeForm(); await loadAdminData(); alert('Trabajador dado de alta.');
    }
  } catch (e) { alert(e.message); }
};
$('btn-import-csv').onclick = async () => {
  try {
    const d = await api('/api/employees/import-csv', { method: 'POST', body: JSON.stringify({ csv: $('csv-text').value }) });
    $('csv-result').innerHTML = `<b>Creados:</b> ${d.creados} · <b>Saltados:</b> ${d.saltados}<br>${(d.errores || []).join('<br>')}`;
    await loadAdminData();
  } catch (e) { $('csv-result').textContent = e.message; }
};

// ---------- Importar Excel ----------
// Lee .xlsx/.xls con SheetJS en el navegador (no se sube el archivo tal cual,
// se convierte a los datos que ya usa el servidor) y también acepta .csv.
function csvEscape(v) {
  const s = v == null ? '' : String(v).trim();
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
async function readSheetRows(file) {
  if (!file) throw new Error('Elige primero el archivo.');
  if (/\.(csv)$/i.test(file.name)) return { type: 'csv', text: await file.text() };
  if (typeof XLSX === 'undefined') throw new Error('No se pudo cargar la librería de Excel. Revisa tu conexión e inténtalo de nuevo.');
  const buf = await file.arrayBuffer();
  const wb = XLSX.read(buf, { type: 'array' });
  // La plantilla tiene 2 hojas: la primera es los datos, la segunda es Instrucciones.
  const ws = wb.Sheets[wb.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json(ws, { defval: '', raw: false });
  return { type: 'json', rows };
}
$('btn-import-excel-personal').onclick = async () => {
  const el = $('excel-personal-result');
  const file = $('file-personal').files[0];
  el.textContent = 'Leyendo archivo…';
  try {
    const parsed = await readSheetRows(file);
    let csv;
    if (parsed.type === 'csv') csv = parsed.text;
    else {
      const header = ['Numero', 'Nombre', 'Puesto', 'Departamento', 'Telefono', 'PIN', 'Centros'];
      const body = parsed.rows.map(r => header.map(h => csvEscape(r[h])).join(','));
      csv = [header.join(','), ...body].join('\n');
    }
    const d = await api('/api/employees/import-csv', { method: 'POST', body: JSON.stringify({ csv }) });
    el.innerHTML = `<b>Creados:</b> ${d.creados} · <b>Saltados:</b> ${d.saltados}<br>${(d.errores || []).join('<br>')}`;
    await loadAdminData();
  } catch (e) { el.textContent = e.message; }
};
$('btn-import-excel-centros').onclick = async () => {
  const el = $('excel-centros-result');
  const file = $('file-centros').files[0];
  el.textContent = 'Leyendo archivo…';
  try {
    const parsed = await readSheetRows(file);
    let payload;
    if (parsed.type === 'csv') payload = { csv: parsed.text };
    else payload = { worksites: parsed.rows.map(r => ({ name: r.Nombre, address: r.Direccion, lat: r.Latitud, lng: r.Longitud, radius_m: r.Radio_m, active: r.Activo })) };
    const d = await api('/api/worksites/import', { method: 'POST', body: JSON.stringify(payload) });
    el.innerHTML = `<b>Creados:</b> ${d.creados} · <b>Saltados:</b> ${d.saltados}<br>${(d.errores || []).join('<br>')}`;
    await loadAdminData();
  } catch (e) { el.textContent = e.message; }
};
function clearWorksiteForm() {
  state.editingWorksiteId = null;
  $('centro-editing').textContent = ''; show($('centro-editing'), false);
  $('btn-add-worksite').textContent = 'Agregar centro';
  show($('btn-cancel-edit-worksite'), false);
  $('c-name').value = ''; $('c-address').value = ''; $('c-lat').value = ''; $('c-lng').value = ''; $('c-radius').value = 150; $('c-active').checked = true;
}
window.editWorksite = id => {
  const w = state.worksites.find(x => x.id === id);
  if (!w) return;
  state.editingWorksiteId = id;
  $('centro-editing').textContent = `Editando ${w.name}. Cambia nombre, dirección, coordenadas, radio o activo y dale en Guardar cambios.`;
  show($('centro-editing'), true);
  $('btn-add-worksite').textContent = 'Guardar cambios';
  show($('btn-cancel-edit-worksite'), true);
  $('c-name').value = w.name || ''; $('c-address').value = w.address || ''; $('c-lat').value = w.lat ?? ''; $('c-lng').value = w.lng ?? ''; $('c-radius').value = w.radius_m || 150; $('c-active').checked = w.active !== false;
  document.getElementById('tab-centros').scrollIntoView({ behavior: 'smooth' });
  $('c-name').focus();
};
$('btn-cancel-edit-worksite').onclick = clearWorksiteForm;
$('btn-add-worksite').onclick = async () => {
  try {
    const body = { name: $('c-name').value.trim(), address: $('c-address').value.trim(), lat: $('c-lat').value === '' ? null : Number($('c-lat').value), lng: $('c-lng').value === '' ? null : Number($('c-lng').value), radius_m: Number($('c-radius').value) || 150, active: $('c-active').checked };
    if (state.editingWorksiteId) {
      await api(`/api/worksites/${state.editingWorksiteId}`, { method: 'PUT', body: JSON.stringify(body) });
      clearWorksiteForm(); await loadAdminData(); alert('Centro actualizado.');
    } else {
      await api('/api/worksites', { method: 'POST', body: JSON.stringify(body) });
      clearWorksiteForm(); await loadAdminData(); alert('Centro agregado.');
    }
  } catch (e) { alert(e.message); }
};
async function loadToday() {
  try {
    const d = await api('/api/today');
    $('k-activos').textContent = d.activos; $('k-entrada').textContent = d.conEntrada; $('k-fuera').textContent = d.fueraZona;
    $('hoy-rows').innerHTML = d.registros.map(r => `<tr><td>${r.hora_local}</td><td>${r.nombre} (${r.numero})</td><td>${r.tipo}</td><td>${r.worksite_name || '—'}</td><td>${r.dentro_zona ? '<span class="badge ok">Dentro</span>' : '<span class="badge bad">Fuera</span>'}${r.fuera_asignacion ? ' <span class="badge warn">Fuera de asignación</span>' : ''}</td></tr>`).join('');
  } catch (e) { console.error(e); }
}
async function loadHistory() {
  try {
    const q = new URLSearchParams({ from: $('h-from').value, to: $('h-to').value });
    const rows = await api(`/api/punches?${q}`);
    $('hist-rows').innerHTML = rows.map(r => `<tr><td>${r.work_date}</td><td>${r.hora_local}</td><td>${r.nombre} (${r.numero})</td><td>${r.tipo}</td><td>${r.worksite_name || '—'}</td><td>${r.dentro_zona ? 'Dentro' : 'Fuera'}</td><td><button type="button" class="secondary" style="width:auto;padding:6px 8px" onclick="correctPunch(${r.id})">Corregir</button></td></tr>`).join('');
  } catch (e) { console.error(e); }
}
$('btn-history').onclick = loadHistory;
window.correctPunch = async id => {
  const tipo = prompt('Nuevo tipo (entrada, salida, comida_inicio, comida_fin):', '');
  if (!tipo) return;
  const motivo = prompt('Motivo de la corrección (obligatorio, queda auditado):', '');
  if (!motivo) { alert('La corrección necesita un motivo.'); return; }
  try { await api(`/api/punches/${id}`, { method: 'PATCH', body: JSON.stringify({ tipo, motivo }) }); alert('Corrección guardada y auditada.'); loadHistory(); }
  catch (e) { alert(e.message); }
};
async function loadReport() {
  try {
    const q = new URLSearchParams({ from: $('r-from').value, to: $('r-to').value });
    const d = await api(`/api/report?${q}`);
    $('report-summary').textContent = `Total de registros: ${d.total}`;
    $('report-rows').innerHTML = d.rows.map(r => `<tr><td>${r[0]}</td><td>${r[1]}</td><td>${r[2]}</td><td>${r[3]}</td><td>${r[5]}</td><td>${r[11] || '—'}</td><td>${r[10]}</td></tr>`).join('');
  } catch (e) { console.error(e); }
}
$('btn-report').onclick = loadReport;
$('btn-report-csv').onclick = async () => {
  const q = new URLSearchParams({ from: $('r-from').value, to: $('r-to').value });
  const r = await fetch(`/api/report.csv?${q}`, { headers: { Authorization: `Bearer ${state.token}` } });
  if (!r.ok) { alert('No se pudo descargar el reporte.'); return; }
  const blob = await r.blob();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = 'reporte-asistencia.csv'; a.click();
  URL.revokeObjectURL(a.href);
};
