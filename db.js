// Capa de base de datos: SQLite local (node:sqlite, sin dependencias nativas)
// y Postgres en producción (DATABASE_URL). La misma API para los dos.
// Los PINs se hashean con bcryptjs en server.js; aquí nunca hay PINs en claro.
const fs = require('fs');
const path = require('path');

const isPg = !!process.env.DATABASE_URL &&
  /^(postgres|postgresql):\/\//i.test(process.env.DATABASE_URL);

let pool = null;   // pg
let sqlite = null; // node:sqlite DatabaseSync

// Convierte "?" en $1, $2... solo para Postgres.
function pgSql(sql) {
  let i = 0;
  return sql.replace(/\?/g, () => `$${++i}`);
}

function init() {
  if (isPg) {
    // eslint-disable-next-line global-require
    const { Pool } = require('pg');
    pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: process.env.PGSSL === 'false' ? false : { rejectUnauthorized: false },
      max: 5,
    });
  } else {
    let DatabaseSync;
    try {
      ({ DatabaseSync } = require('node:sqlite'));
    } catch (e) {
      throw new Error(
        'No se pudo cargar node:sqlite. Tu Node es ' + process.version +
        ' y necesitas Node 24+. En Render pon la variable NODE_VERSION=24 (ya viene en render.yaml y .nvmrc). ' +
        'Si tienes DATABASE_URL de Postgres, revisa que esté puesta, así no usa SQLite. Error original: ' + e.message
      );
    }
    const dbPath = process.env.DB_PATH || './data/asistencia.db';
    if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
    sqlite = new DatabaseSync(dbPath);
    sqlite.exec('PRAGMA foreign_keys = ON');
  }
}

// Ejecuta una sentencia sin devolver filas.
async function run(sql, params = []) {
  if (isPg) { await pool.query(pgSql(sql), params); return; }
  sqlite.prepare(sql).run(...params);
}

// Devuelve una fila o undefined.
async function get(sql, params = []) {
  if (isPg) { const r = await pool.query(pgSql(sql), params); return r.rows[0]; }
  return sqlite.prepare(sql).get(...params);
}

// Devuelve todas las filas.
async function all(sql, params = []) {
  if (isPg) { const r = await pool.query(pgSql(sql), params); return r.rows; }
  return sqlite.prepare(sql).all(...params);
}

// Inserta y devuelve el id generado.
async function insert(sql, params = []) {
  if (isPg) {
    const r = await pool.query(`${pgSql(sql)} RETURNING id`, params);
    return r.rows[0].id;
  }
  const info = sqlite.prepare(sql).run(...params);
  return Number(info.lastInsertRowid);
}

let DDL_SQLITE = null;
try {
  DDL_SQLITE = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
} catch (e) {
  // En Postgres no se necesita schema.sql, así que no debe tumbar el arranque.
  // En SQLite sí se necesita: migrate() dará el error claro.
  if (!isPg) {
    console.error('FALTA schema.sql en ' + path.join(__dirname, 'schema.sql') + '. Súbelo a GitHub en la misma carpeta que server.js y db.js. Error: ' + e.message);
  }
  DDL_SQLITE = null;
}

// DDL equivalente para Postgres (SERIAL en vez de AUTOINCREMENT, BOOLEAN, etc).
const DDL_PG = `
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS admin_auth (id INTEGER PRIMARY KEY CHECK (id = 1), pin_hash TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS worksites (id SERIAL PRIMARY KEY, name TEXT NOT NULL UNIQUE, address TEXT, lat DOUBLE PRECISION, lng DOUBLE PRECISION, radius_m INTEGER NOT NULL DEFAULT 150, active BOOLEAN NOT NULL DEFAULT TRUE, is_general BOOLEAN NOT NULL DEFAULT FALSE, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS employees (id SERIAL PRIMARY KEY, numero TEXT NOT NULL UNIQUE, nombre TEXT NOT NULL, puesto TEXT, departamento TEXT, telefono TEXT, pin_hash TEXT NOT NULL, activo BOOLEAN NOT NULL DEFAULT TRUE, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS employee_worksites (employee_id INTEGER NOT NULL REFERENCES employees(id), worksite_id INTEGER NOT NULL REFERENCES worksites(id), PRIMARY KEY (employee_id, worksite_id));
CREATE TABLE IF NOT EXISTS punches (id SERIAL PRIMARY KEY, employee_id INTEGER NOT NULL REFERENCES employees(id), worksite_id INTEGER REFERENCES worksites(id), worksite_name TEXT, work_date TEXT NOT NULL, server_time_utc TEXT NOT NULL, hora_local TEXT NOT NULL, tipo TEXT NOT NULL CHECK (tipo IN ('entrada','salida','comida_inicio','comida_fin')), lat DOUBLE PRECISION NOT NULL, lng DOUBLE PRECISION NOT NULL, accuracy_m DOUBLE PRECISION, distance_m DOUBLE PRECISION, dentro_zona BOOLEAN NOT NULL DEFAULT FALSE, fuera_asignacion BOOLEAN NOT NULL DEFAULT FALSE, location_source TEXT NOT NULL CHECK (location_source IN ('gps','manual')), notas TEXT, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_punches_employee_date ON punches(employee_id, work_date);
CREATE INDEX IF NOT EXISTS idx_punches_date ON punches(work_date);
CREATE TABLE IF NOT EXISTS corrections (id SERIAL PRIMARY KEY, punch_id INTEGER NOT NULL REFERENCES punches(id), admin_id TEXT NOT NULL, campo TEXT NOT NULL, valor_anterior TEXT, valor_nuevo TEXT, motivo TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, role TEXT NOT NULL CHECK (role IN ('admin','worker')), employee_id INTEGER REFERENCES employees(id), expires_at TEXT NOT NULL, created_at TEXT NOT NULL);
`;

async function migrate() {
  if (isPg) { await pool.query(DDL_PG); return; }
  if (!DDL_SQLITE) throw new Error('Falta schema.sql en el servidor. Súbelo a GitHub en la misma carpeta que server.js.');
  sqlite.exec(DDL_SQLITE);
}

// --- Hora del servidor en America/Mexico_City (la que vale legalmente) ---
function nowMexico() {
  const now = new Date();
  const fmtDate = new Intl.DateTimeFormat('es-MX', { timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit', day: '2-digit' });
  const fmtTime = new Intl.DateTimeFormat('es-MX', { timeZone: 'America/Mexico_City', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
  const p = Object.fromEntries(fmtDate.formatToParts(now).map(x => [x.type, x.value]));
  const workDate = `${p.year}-${p.month}-${p.day}`;
  return { now, workDate, horaLocal: fmtTime.format(now), utcIso: now.toISOString() };
}

// Distancia en metros (Haversine).
function distanceM(lat1, lng1, lat2, lng2) {
  if (lat1 == null || lng1 == null || lat2 == null || lng2 == null) return null;
  const R = 6371000, toRad = d => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1), dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(a)));
}

module.exports = { isPg, init, migrate, run, get, all, insert, nowMexico, distanceM };
