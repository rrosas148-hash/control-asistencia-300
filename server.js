// Control de Asistencia — versión COMPLETA (servidor + base de datos).
// Stack: Node.js + Express. SQLite local (node:sqlite) y Postgres en producción.
// La hora que vale es la del SERVIDOR en America/Mexico_City, no la del celular.
// Los PINs se guardan hasheados con bcryptjs. Nunca hay PINs en texto plano en
// la base, en el código ni en el repo (ver .env.example).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const bcrypt = require('bcryptjs');

// --- .env manual (sin dependencias extra) ---
try {
  for (const line of fs.readFileSync(path.join(__dirname, '.env'), 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch { /* sin .env: se usan las variables del sistema / hosting */ }

const db = require('./db');
db.init();

const app = express();
app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname, 'public')));
// Rutas separadas: /checar solo para trabajadores, /admin solo para administrador.
// Las dos sirven la misma app, el frontend decide qué login mostrar según la ruta.
function serveIndex(req, res) {
  const indexPath = path.join(__dirname, 'public', 'index.html');
  if (fs.existsSync(indexPath)) return res.sendFile(indexPath);
  return res.status(500).send(
    'Falta public/index.html en el servidor. Súbelo a GitHub en la misma carpeta que server.js. ' +
    'Archivos esperados: public/index.html, public/app.js, public/style.css'
  );
}
app.get('/', serveIndex);
app.get(['/checar', '/trabajador', '/admin', '/administrador'], serveIndex);

const SESSION_SECRET = process.env.SESSION_SECRET || 'cambia-este-secreto';
const TOKEN_TTL_MS = 12 * 60 * 60 * 1000; // 12 h
const TIPOS = ['entrada', 'salida', 'comida_inicio', 'comida_fin'];
const bool = v => (v === true || v === 1 || v === '1' ? 1 : 0);
const pgBool = v => (db.isPg ? !!v : bool(v)); // Postgres quiere true/false, SQLite quiere 1/0
const toBool = v => (v === true || v === 1 || v === 't' || v === 'true');
const norm = v => (v == null ? null : String(v).trim());
const isoNow = () => new Date().toISOString();

// --- Sesiones (token opaco guardado en BD, expira en 12 h) ---
async function createSession(role, employeeId) {
  const token = crypto.randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + TOKEN_TTL_MS).toISOString();
  await db.run(
    'INSERT INTO sessions (token, role, employee_id, expires_at, created_at) VALUES (?, ?, ?, ?, ?)',
    [token, role, employeeId || null, expires, isoNow()],
  );
  return token;
}

async function auth(req, res, next) {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token) return res.status(401).json({ error: 'Sin sesión. Inicia sesión.' });
  const s = await db.get('SELECT * FROM sessions WHERE token = ?', [token]);
  if (!s || new Date(s.expires_at) <= new Date()) {
    return res.status(401).json({ error: 'Sesión vencida. Inicia sesión de nuevo.' });
  }
  req.session = s;
  return next();
}
function requireAdmin(req, res, next) {
  if (req.session.role !== 'admin') return res.status(403).json({ error: 'Solo el administrador puede hacer esto.' });
  return next();
}
const asyncH = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// --- Geocerca: valida contra los centros asignados, detecta el más cercano ---
async function evaluarUbicacion(employeeId, lat, lng) {
  const assigned = await db.all(
    `SELECT w.* FROM worksites w JOIN employee_worksites ew ON ew.worksite_id = w.id
     WHERE ew.employee_id = ? AND w.active = ? AND w.lat IS NOT NULL AND w.lng IS NOT NULL`,
    [employeeId, db.isPg ? true : 1],
  );
  const allActive = await db.all(
    'SELECT * FROM worksites WHERE active = ? AND lat IS NOT NULL AND lng IS NOT NULL',
    [db.isPg ? true : 1],
  );
  const general = await db.get(
    'SELECT * FROM worksites WHERE is_general = ? AND active = ? LIMIT 1',
    [db.isPg ? true : 1, db.isPg ? true : 1],
  );
  const pool = assigned.length ? allActive : (general ? [general] : allActive);
  let best = null;
  for (const w of pool) {
    const d = db.distanceM(lat, lng, Number(w.lat), Number(w.lng));
    if (best === null || d < best.distance) best = { worksite: w, distance: d };
  }
  if (!best) return { worksiteId: null, worksiteName: null, distance: null, dentro: false, fueraAsignacion: false };
  const dentro = best.distance <= Number(best.worksite.radius_m || 150);
  // Fuera de asignación: cayó DENTRO de un centro activo que no le toca.
  // Por eso el "más cercano" se busca entre TODOS los centros activos
  // (no solo los asignados): si no, un checar dentro de Sucursal Sur se
  // reportaba como "Centro General a 2 489 m" en vez de fuera de asignación.
  const fueraAsignacion = assigned.length > 0 && dentro
    && !new Set(assigned.map(w => Number(w.id))).has(Number(best.worksite.id));
  return {
    worksiteId: Number(best.worksite.id),
    worksiteName: best.worksite.name,
    distance: best.distance,
    dentro,
    fueraAsignacion,
  };
}

// --- CSV (7 columnas exactas). Parser mínimo con comillas. ---
function parseCsv(text) {
  const rows = [];
  let row = [], cur = '', inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else inQ = false; }
      else cur += c;
    } else if (c === '"') inQ = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cur); cur = '';
      if (row.some(v => v.trim() !== '')) rows.push(row);
      row = [];
    } else cur += c;
  }
  if (cur !== '' || row.length) { row.push(cur); if (row.some(v => v.trim() !== '')) rows.push(row); }
  return rows;
}
const CSV_HEADER = ['Numero', 'Nombre', 'Puesto', 'Departamento', 'Telefono', 'PIN', 'Centros'];

function csvCell(v) {
  const s = v == null ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

async function findOrCreateWorksiteByName(name, actor) {
  const n = norm(name);
  if (!n) return null;
  let w = await db.get('SELECT * FROM worksites WHERE name = ?', [n]);
  if (w) return Number(w.id);
  return db.insert(
    'INSERT INTO worksites (name, address, lat, lng, radius_m, active, is_general, created_at, updated_at) VALUES (?, ?, NULL, NULL, 150, ?, ?, ?, ?)',
    [n, null, db.isPg ? true : 1, db.isPg ? false : 0, isoNow(), isoNow()],
  );
}

// ==================== AUTH ====================
app.get('/api/auth/status', asyncH(async (req, res) => {
  const a = await db.get('SELECT id FROM admin_auth WHERE id = 1', []);
  res.json({ hasAdmin: !!a });
}));

app.post('/api/auth/setup-admin', asyncH(async (req, res) => {
  const existing = await db.get('SELECT id FROM admin_auth WHERE id = 1', []);
  if (existing) return res.status(400).json({ error: 'El PIN de administrador ya existe.' });
  const pin = norm(req.body && req.body.pin);
  if (!/^\d{4,6}$/.test(pin || '')) return res.status(400).json({ error: 'El PIN debe tener 4 a 6 dígitos.' });
  const hash = await bcrypt.hash(pin, 10);
  await db.run('INSERT INTO admin_auth (id, pin_hash, created_at, updated_at) VALUES (1, ?, ?, ?)', [hash, isoNow(), isoNow()]);
  const token = await createSession('admin', null);
  res.json({ ok: true, token, role: 'admin' });
}));

app.post('/api/auth/login-admin', asyncH(async (req, res) => {
  const a = await db.get('SELECT * FROM admin_auth WHERE id = 1', []);
  if (!a) return res.status(400).json({ error: 'Aún no hay PIN de administrador. Créalo primero.' });
  const pin = norm(req.body && req.body.pin);
  if (!pin || !(await bcrypt.compare(pin, a.pin_hash))) return res.status(401).json({ error: 'PIN incorrecto.' });
  const token = await createSession('admin', null);
  res.json({ ok: true, token, role: 'admin' });
}));

app.post('/api/auth/login-worker', asyncH(async (req, res) => {
  const numero = norm(req.body && req.body.numero);
  const pin = norm(req.body && req.body.pin);
  if (!numero || !pin) return res.status(400).json({ error: 'Escribe tu número de empleado y tu PIN.' });
  const e = await db.get('SELECT * FROM employees WHERE numero = ?', [numero]);
  if (!e || !toBool(e.activo)) return res.status(401).json({ error: 'Número no encontrado en el catálogo.' });
  if (!(await bcrypt.compare(pin, e.pin_hash))) return res.status(401).json({ error: 'PIN incorrecto.' });
  const token = await createSession('worker', Number(e.id));
  const sites = await db.all(
    'SELECT w.id, w.name FROM worksites w JOIN employee_worksites ew ON ew.worksite_id = w.id WHERE ew.employee_id = ?',
    [Number(e.id)],
  );
  res.json({ ok: true, token, role: 'worker', employee: { id: Number(e.id), numero: e.numero, nombre: e.nombre, puesto: e.puesto, departamento: e.departamento, worksites: sites } });
}));

app.post('/api/auth/logout', auth, asyncH(async (req, res) => {
  await db.run('DELETE FROM sessions WHERE token = ?', [req.session.token]);
  res.json({ ok: true });
}));

// ==================== CENTROS (admin) ====================
app.get('/api/worksites', auth, asyncH(async (req, res) => {
  const rows = await db.all('SELECT * FROM worksites ORDER BY is_general DESC, name ASC', []);
  const out = [];
  for (const w of rows) {
    const c = await db.get('SELECT COUNT(*) AS n FROM employee_worksites WHERE worksite_id = ?', [Number(w.id)]);
    out.push({ ...w, id: Number(w.id), active: toBool(w.active), is_general: toBool(w.is_general), empleados: Number(c.n) });
  }
  res.json(out);
}));

app.post('/api/worksites', auth, requireAdmin, asyncH(async (req, res) => {
  const b = req.body || {};
  const name = norm(b.name);
  if (!name) return res.status(400).json({ error: 'El centro necesita un nombre.' });
  const lat = b.lat === '' || b.lat == null ? null : Number(b.lat);
  const lng = b.lng === '' || b.lng == null ? null : Number(b.lng);
  if ((lat != null && (Number.isNaN(lat) || lat < -90 || lat > 90)) || (lng != null && (Number.isNaN(lng) || lng < -180 || lng > 180))) {
    return res.status(400).json({ error: 'Latitud entre -90 y 90, longitud entre -180 y 180.' });
  }
  const id = await db.insert(
    'INSERT INTO worksites (name, address, lat, lng, radius_m, active, is_general, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [name, norm(b.address), lat, lng, Number(b.radius_m) || 150, pgBool(b.active !== false), db.isPg ? false : 0, isoNow(), isoNow()],
  );
  res.json({ ok: true, id });
}));

app.put('/api/worksites/:id', auth, requireAdmin, asyncH(async (req, res) => {
  const b = req.body || {};
  const w = await db.get('SELECT * FROM worksites WHERE id = ?', [req.params.id]);
  if (!w) return res.status(404).json({ error: 'Centro no encontrado.' });
  const lat = b.lat === '' || b.lat == null ? null : Number(b.lat);
  const lng = b.lng === '' || b.lng == null ? null : Number(b.lng);
  await db.run(
    'UPDATE worksites SET name = ?, address = ?, lat = ?, lng = ?, radius_m = ?, active = ?, updated_at = ? WHERE id = ?',
    [norm(b.name) || w.name, norm(b.address), lat, lng, Number(b.radius_m) || 150, pgBool(b.active !== false), isoNow(), req.params.id],
  );
  res.json({ ok: true });
}));

// Importar centros desde Excel (JSON) o CSV. Plantilla: plantilla_centros.xlsx
// Columnas: Nombre, Direccion, Latitud, Longitud, Radio_m, Activo (Si/No)
app.post('/api/worksites/import', auth, requireAdmin, asyncH(async (req, res) => {
  const b = req.body || {};
  let rows = [];
  if (Array.isArray(b.worksites)) rows = b.worksites;
  else if (typeof b.csv === 'string' && b.csv.trim()) {
    const parsed = parseCsv(b.csv);
    if (!parsed.length) return res.status(400).json({ error: 'El archivo está vacío.' });
    const header = parsed[0].map(h => h.trim());
    const expected = ['Nombre', 'Direccion', 'Latitud', 'Longitud', 'Radio_m', 'Activo'];
    if (header.join(',') !== expected.join(',')) return res.status(400).json({ error: `El encabezado debe ser exactamente: ${expected.join(',')}` });
    rows = parsed.slice(1).map(r => ({ Nombre: r[0], Direccion: r[1], Latitud: r[2], Longitud: r[3], Radio_m: r[4], Activo: r[5] }));
  } else return res.status(400).json({ error: 'Manda worksites (JSON) o csv.' });
  const result = { creados: 0, saltados: 0, errores: [] };
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i] || {};
    const name = norm(r.name ?? r.Nombre);
    const address = norm(r.address ?? r.Direccion);
    const latRaw = r.lat ?? r.Latitud;
    const lngRaw = r.lng ?? r.Longitud;
    const lat = latRaw === '' || latRaw == null ? null : Number(latRaw);
    const lng = lngRaw === '' || lngRaw == null ? null : Number(lngRaw);
    const radiusRaw = r.radius_m ?? r.Radio_m;
    const radius = Number(radiusRaw) || 150;
    const actRaw = r.active ?? r.Activo;
    const active = actRaw === false || String(actRaw).trim().toLowerCase() === 'no' || String(actRaw).trim() === '0' ? false : true;
    try {
      if (!name) throw new Error('falta nombre');
      if (name.toUpperCase().includes('EJEMPLO - BORRAR')) { result.saltados++; result.errores.push(`Fila ${i + 2}: fila de ejemplo, se saltó`); continue; }
      if (lat != null && (Number.isNaN(lat) || lat < -90 || lat > 90)) throw new Error('latitud inválida (-90 a 90)');
      if (lng != null && (Number.isNaN(lng) || lng < -180 || lng > 180)) throw new Error('longitud inválida (-180 a 180)');
      if (radius < 10 || radius > 5000) throw new Error('radio inválido (10 a 5000 m)');
      const exists = await db.get('SELECT id FROM worksites WHERE name = ?', [name]);
      if (exists) { result.saltados++; result.errores.push(`Fila ${i + 2}: centro ${name} ya existe, se saltó`); continue; }
      await db.insert(
        'INSERT INTO worksites (name, address, lat, lng, radius_m, active, is_general, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [name, address || null, lat, lng, radius, pgBool(active), db.isPg ? false : 0, isoNow(), isoNow()],
      );
      result.creados++;
    } catch (err) {
      result.saltados++;
      result.errores.push(`Fila ${i + 2}: ${err.message}`);
    }
  }
  res.json({ ok: true, ...result });
}));

// ==================== PERSONAL (admin) ====================
function employeePublic(e, sites) {
  return { id: Number(e.id), numero: e.numero, nombre: e.nombre, puesto: e.puesto, departamento: e.departamento, telefono: e.telefono, activo: toBool(e.activo), worksites: sites || [] };
}

app.get('/api/employees', auth, requireAdmin, asyncH(async (req, res) => {
  const rows = await db.all('SELECT * FROM employees ORDER BY nombre ASC', []);
  const out = [];
  for (const e of rows) {
    const sites = await db.all(
      'SELECT w.id, w.name FROM worksites w JOIN employee_worksites ew ON ew.worksite_id = w.id WHERE ew.employee_id = ?',
      [Number(e.id)],
    );
    out.push(employeePublic(e, sites));
  }
  res.json(out);
}));

app.post('/api/employees', auth, requireAdmin, asyncH(async (req, res) => {
  const b = req.body || {};
  const numero = norm(b.numero);
  const nombre = norm(b.nombre);
  const pin = norm(b.pin);
  if (!numero || !nombre) return res.status(400).json({ error: 'Número y nombre son obligatorios.' });
  if (!/^\d{4,6}$/.test(pin || '')) return res.status(400).json({ error: 'El PIN debe tener 4 a 6 dígitos y es obligatorio.' });
  const hash = await bcrypt.hash(pin, 10);
  const id = await db.insert(
    'INSERT INTO employees (numero, nombre, puesto, departamento, telefono, pin_hash, activo, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [numero, nombre, norm(b.puesto), norm(b.departamento), norm(b.telefono), hash, pgBool(b.activo !== false), isoNow(), isoNow()],
  );
  const siteIds = Array.isArray(b.worksiteIds) ? b.worksiteIds : [];
  for (const wid of siteIds) await db.run('INSERT INTO employee_worksites (employee_id, worksite_id) VALUES (?, ?)', [id, Number(wid)]);
  res.json({ ok: true, id });
}));

app.put('/api/employees/:id', auth, requireAdmin, asyncH(async (req, res) => {
  const b = req.body || {};
  const e = await db.get('SELECT * FROM employees WHERE id = ?', [req.params.id]);
  if (!e) return res.status(404).json({ error: 'Trabajador no encontrado.' });
  const sets = ['numero = ?', 'nombre = ?', 'puesto = ?', 'departamento = ?', 'telefono = ?', 'activo = ?', 'updated_at = ?'];
  const vals = [norm(b.numero) || e.numero, norm(b.nombre) || e.nombre, norm(b.puesto), norm(b.departamento), norm(b.telefono), pgBool(b.activo !== false), isoNow()];
  if (norm(b.pin)) {
    if (!/^\d{4,6}$/.test(norm(b.pin))) return res.status(400).json({ error: 'El PIN debe tener 4 a 6 dígitos.' });
    sets.push('pin_hash = ?');
    vals.push(await bcrypt.hash(norm(b.pin), 10));
  }
  await db.run(`UPDATE employees SET ${sets.join(', ')} WHERE id = ?`, [...vals, req.params.id]);
  if (Array.isArray(b.worksiteIds)) {
    await db.run('DELETE FROM employee_worksites WHERE employee_id = ?', [req.params.id]);
    for (const wid of b.worksiteIds) await db.run('INSERT INTO employee_worksites (employee_id, worksite_id) VALUES (?, ?)', [req.params.id, Number(wid)]);
  }
  res.json({ ok: true });
}));

app.post('/api/employees/import-csv', auth, requireAdmin, asyncH(async (req, res) => {
  const text = String((req.body && req.body.csv) || '');
  const rows = parseCsv(text);
  if (!rows.length) return res.status(400).json({ error: 'El CSV está vacío.' });
  const header = rows[0].map(h => h.trim());
  if (header.join(',') !== CSV_HEADER.join(',')) {
    return res.status(400).json({ error: `El encabezado debe ser exactamente: ${CSV_HEADER.join(',')}` });
  }
  const result = { creados: 0, saltados: 0, errores: [] };
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    const [numero, nombre, puesto, departamento, telefono, pin, centros] = r.map(v => (v || '').trim());
    try {
      if (!numero || !nombre) throw new Error('falta número o nombre');
      if (!/^\d{4,6}$/.test(pin)) throw new Error('PIN inválido (4 a 6 dígitos)');
      const exists = await db.get('SELECT id FROM employees WHERE numero = ?', [numero]);
      if (exists) { result.saltados++; result.errores.push(`Fila ${i + 1}: número ${numero} ya existe, se saltó`); continue; }
      const hash = await bcrypt.hash(pin, 10);
      const id = await db.insert(
        'INSERT INTO employees (numero, nombre, puesto, departamento, telefono, pin_hash, activo, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [numero, nombre, puesto || null, departamento || null, telefono || null, hash, db.isPg ? true : 1, isoNow(), isoNow()],
      );
      if (centros) {
        for (const name of centros.split(';')) {
          const wid = await findOrCreateWorksiteByName(name, 'import');
          if (wid) await db.run('INSERT INTO employee_worksites (employee_id, worksite_id) VALUES (?, ?)', [id, wid]);
        }
      }
      result.creados++;
    } catch (err) {
      result.saltados++;
      result.errores.push(`Fila ${i + 1}: ${err.message}`);
    }
  }
  res.json({ ok: true, ...result });
}));

// ==================== CHECAR ====================
app.post('/api/punches', auth, asyncH(async (req, res) => {
  const b = req.body || {};
  const tipo = norm(b.tipo);
  if (!TIPOS.includes(tipo)) return res.status(400).json({ error: 'Tipo inválido. Usa entrada, salida, comida_inicio o comida_fin.' });
  // El trabajador solo puede checar por sí mismo; el admin indica el empleado.
  const employeeId = req.session.role === 'worker' ? Number(req.session.employee_id) : Number(b.employee_id);
  if (!employeeId) return res.status(400).json({ error: 'Falta el trabajador.' });
  const e = await db.get('SELECT * FROM employees WHERE id = ?', [employeeId]);
  if (!e || !toBool(e.activo)) return res.status(404).json({ error: 'Trabajador no encontrado o inactivo.' });
  const lat = Number(b.lat);
  const lng = Number(b.lng);
  if (Number.isNaN(lat) || Number.isNaN(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return res.status(400).json({ error: 'Coordenadas inválidas. Latitud -90 a 90, longitud -180 a 180.' });
  }
  const locationSource = b.locationSource === 'manual' ? 'manual' : 'gps';
  const ev = await evaluarUbicacion(employeeId, lat, lng);
  const t = db.nowMexico();
  const notas = [];
  if (locationSource === 'manual') notas.push('Ubicación manual (GPS bloqueado en el navegador)');
  if (ev.fueraAsignacion) notas.push('Fuera de asignación');
  if (norm(b.notas)) notas.push(norm(b.notas));
  const id = await db.insert(
    `INSERT INTO punches (employee_id, worksite_id, worksite_name, work_date, server_time_utc, hora_local, tipo,
      lat, lng, accuracy_m, distance_m, dentro_zona, fuera_asignacion, location_source, notas, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [employeeId, ev.worksiteId, ev.worksiteName, t.workDate, t.utcIso, t.horaLocal, tipo, lat, lng,
      b.accuracy == null ? null : Number(b.accuracy), ev.distance,
      db.isPg ? ev.dentro : (ev.dentro ? 1 : 0), db.isPg ? ev.fueraAsignacion : (ev.fueraAsignacion ? 1 : 0),
      locationSource, notas.join('. ') || null, isoNow()],
  );
  res.json({
    ok: true, id, horaLocal: t.horaLocal, workDate: t.workDate,
    centro: ev.worksiteName, distanciaM: ev.distance, dentro: ev.dentro,
    fueraAsignacion: ev.fueraAsignacion, locationSource,
  });
}));

// ==================== HOY / HISTORIAL / REPORTE ====================
async function punchRows(whereSql, params) {
  const rows = await db.all(
    `SELECT p.*, e.numero, e.nombre, e.departamento FROM punches p
     JOIN employees e ON e.id = p.employee_id ${whereSql}
     ORDER BY p.work_date DESC, p.hora_local DESC, p.id DESC`,
    params,
  );
  return rows.map(r => ({ ...r, id: Number(r.id), dentro_zona: toBool(r.dentro_zona), fuera_asignacion: toBool(r.fuera_asignacion) }));
}

app.get('/api/today', auth, asyncH(async (req, res) => {
  const t = db.nowMexico();
  const rows = await punchRows('WHERE p.work_date = ?', [t.workDate]);
  const empleados = await db.get('SELECT COUNT(*) AS n FROM employees WHERE activo = ?', [db.isPg ? true : 1]);
  const conEntrada = new Set(rows.filter(r => r.tipo === 'entrada').map(r => r.employee_id)).size;
  res.json({
    fecha: t.workDate, horaServidor: t.horaLocal, activos: Number(empleados.n),
    conEntrada, sinEntrada: Number(empleados.n) - conEntrada,
    fueraZona: rows.filter(r => !r.dentro_zona).length, registros: rows,
  });
}));

app.get('/api/punches', auth, asyncH(async (req, res) => {
  const { from, to, employee_id, departamento } = req.query;
  const conds = [];
  const params = [];
  if (from) { conds.push('p.work_date >= ?'); params.push(from); }
  if (to) { conds.push('p.work_date <= ?'); params.push(to); }
  if (employee_id) { conds.push('p.employee_id = ?'); params.push(Number(employee_id)); }
  if (departamento) { conds.push('e.departamento = ?'); params.push(departamento); }
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  res.json(await punchRows(where, params));
}));

// Corrección auditada: se guarda el valor anterior, quién, cuándo y por qué.
app.patch('/api/punches/:id', auth, requireAdmin, asyncH(async (req, res) => {
  const b = req.body || {};
  const motivo = norm(b.motivo);
  if (!motivo) return res.status(400).json({ error: 'La corrección necesita un motivo.' });
  const p = await db.get('SELECT * FROM punches WHERE id = ?', [req.params.id]);
  if (!p) return res.status(404).json({ error: 'Registro no encontrado.' });
  const allowed = { tipo: 'tipo', notas: 'notas', worksite_name: 'worksite_name' };
  let changed = 0;
  for (const [campo, col] of Object.entries(allowed)) {
    if (b[campo] !== undefined && String(b[campo]) !== String(p[col])) {
      if (campo === 'tipo' && !TIPOS.includes(b[campo])) return res.status(400).json({ error: 'Tipo inválido.' });
      await db.run(
        'INSERT INTO corrections (punch_id, admin_id, campo, valor_anterior, valor_nuevo, motivo, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [p.id, 'admin', campo, String(p[col] ?? ''), String(b[campo] ?? ''), motivo, isoNow()],
      );
      await db.run(`UPDATE punches SET ${col} = ? WHERE id = ?`, [b[campo], p.id]);
      changed++;
    }
  }
  if (!changed) return res.status(400).json({ error: 'No hay cambios.' });
  res.json({ ok: true, correcciones: changed });
}));

app.get('/api/punches/:id/corrections', auth, requireAdmin, asyncH(async (req, res) => {
  res.json(await db.all('SELECT * FROM corrections WHERE punch_id = ? ORDER BY created_at DESC', [req.params.id]));
}));

const REPORT_HEADER = ['Fecha', 'Hora servidor', 'Número', 'Nombre', 'Departamento', 'Tipo', 'Latitud', 'Longitud', 'Precisión', 'Distancia', 'Dentro/Fuera', 'Centro', 'Notas'];
function reportRows(rows) {
  return rows.map(r => [r.work_date, r.hora_local, r.numero, r.nombre, r.departamento || '', r.tipo, r.lat, r.lng, r.accuracy_m ?? '', r.distance_m ?? '', r.dentro_zona ? 'Dentro' : 'Fuera', r.worksite_name || '', (r.notas || '') + (r.fuera_asignacion ? ' Fuera de asignación' : '')]);
}

app.get('/api/report', auth, requireAdmin, asyncH(async (req, res) => {
  const { from, to } = req.query;
  const conds = [];
  const params = [];
  if (from) { conds.push('p.work_date >= ?'); params.push(from); }
  if (to) { conds.push('p.work_date <= ?'); params.push(to); }
  const rows = await punchRows(conds.length ? `WHERE ${conds.join(' AND ')}` : '', params);
  res.json({ header: REPORT_HEADER, rows: reportRows(rows), total: rows.length });
}));

app.get('/api/report.csv', auth, requireAdmin, asyncH(async (req, res) => {
  const { from, to } = req.query;
  const conds = [];
  const params = [];
  if (from) { conds.push('p.work_date >= ?'); params.push(from); }
  if (to) { conds.push('p.work_date <= ?'); params.push(to); }
  const rows = await punchRows(conds.length ? `WHERE ${conds.join(' AND ')}` : '', params);
  const csv = [REPORT_HEADER, ...reportRows(rows)].map(r => r.map(csvCell).join(',')).join('\n');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="reporte-asistencia-${from || 'inicio'}_a_${to || 'hoy'}.csv"`);
  res.send(`\uFEFF${csv}\n`);
}));

// ==================== ARRANQUE ====================
app.get('/api/health', (req, res) => res.json({ ok: true, db: db.isPg ? 'postgres' : 'sqlite', time: db.nowMexico() }));

app.use((err, req, res, next) => {
  // eslint-disable-next-line no-console
  console.error(err);
  res.status(500).json({ error: 'Error del servidor. Inténtalo de nuevo.' });
});

async function seedDemo() {
  if (process.env.SEED_DEMO === 'false') return;
  const count = await db.get('SELECT COUNT(*) AS n FROM employees', []);
  if (Number(count.n) > 0) return;
  const now = isoNow();
  const generalId = await db.insert(
    'INSERT INTO worksites (name, address, lat, lng, radius_m, active, is_general, created_at, updated_at) VALUES (?, ?, ?, ?, 150, ?, ?, ?, ?)',
    ['Centro General', 'Nezahualcóyotl, Estado de México', 19.4375, -99.1748, db.isPg ? true : 1, db.isPg ? true : 1, now, now],
  );
  const surId = await db.insert(
    'INSERT INTO worksites (name, address, lat, lng, radius_m, active, is_general, created_at, updated_at) VALUES (?, ?, ?, ?, 150, ?, ?, ?, ?)',
    ['Sucursal Sur', 'Sucursal Sur (demo, completa sus coordenadas)', 19.42, -99.16, db.isPg ? true : 1, db.isPg ? false : 0, now, now],
  );
  // SOLO DEMO: estos PINs son públicos en el README para probar. Bórralos
  // antes de usarlo en serio y pon SEED_DEMO=false en producción.
  const demo = [
    ['101', 'Juan Pérez', 'Operador', 'Operaciones', '5512345678', '1234', [generalId, surId]],
    ['102', 'María López', 'Supervisora', 'Operaciones', '5598765432', '2345', [generalId]],
    ['103', 'Carlos Ruiz', 'Ayudante', 'Operaciones', '5511112222', '3456', [surId]],
  ];
  for (const [numero, nombre, puesto, depto, tel, pin, sites] of demo) {
    const hash = await bcrypt.hash(pin, 10);
    const id = await db.insert(
      'INSERT INTO employees (numero, nombre, puesto, departamento, telefono, pin_hash, activo, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [numero, nombre, puesto, depto, tel, hash, db.isPg ? true : 1, now, now],
    );
    for (const wid of sites) await db.run('INSERT INTO employee_worksites (employee_id, worksite_id) VALUES (?, ?)', [id, wid]);
  }
  // eslint-disable-next-line no-console
  console.log('Catálogo DEMO creado (101/102/103). Bórralo antes de usarlo en serio.');
}

async function start() {
  await db.migrate();
  // PIN de admin desde variable de entorno, solo si aún no existe admin.
  const adminPin = process.env.ADMIN_PIN;
  if (adminPin && /^\d{4,6}$/.test(adminPin)) {
    const existing = await db.get('SELECT id FROM admin_auth WHERE id = 1', []);
    if (!existing) {
      await db.run('INSERT INTO admin_auth (id, pin_hash, created_at, updated_at) VALUES (1, ?, ?, ?)',
        [await bcrypt.hash(adminPin, 10), isoNow(), isoNow()]);
    }
  }
  await seedDemo();
  const port = Number(process.env.PORT) || 3000;
  app.listen(port, () => {
    // eslint-disable-next-line no-console
    console.log(`Control de Asistencia escuchando en puerto ${port} (${db.isPg ? 'Postgres' : 'SQLite'})`);
  });
}

if (require.main === module) start();
module.exports = app;
