-- Control de Asistencia — esquema canónico (dialecto SQLite).
-- En Postgres el servidor aplica el DDL equivalente (ver db.js, migraciones).
-- La hora que vale es la del SERVIDOR en America/Mexico_City; se guarda
-- la marca UTC y también la fecha/hora local de México al momento del registro.

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- PIN del administrador hasheado (bcrypt). Nunca en texto plano.
CREATE TABLE IF NOT EXISTS admin_auth (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  pin_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS worksites (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  address TEXT,
  lat REAL,
  lng REAL,
  radius_m INTEGER NOT NULL DEFAULT 150,
  active INTEGER NOT NULL DEFAULT 1,
  is_general INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS employees (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  numero TEXT NOT NULL UNIQUE,
  nombre TEXT NOT NULL,
  puesto TEXT,
  departamento TEXT,
  telefono TEXT,
  pin_hash TEXT NOT NULL,
  activo INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS employee_worksites (
  employee_id INTEGER NOT NULL REFERENCES employees(id),
  worksite_id INTEGER NOT NULL REFERENCES worksites(id),
  PRIMARY KEY (employee_id, worksite_id)
);

CREATE TABLE IF NOT EXISTS punches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_id INTEGER NOT NULL REFERENCES employees(id),
  worksite_id INTEGER REFERENCES worksites(id),
  worksite_name TEXT,
  work_date TEXT NOT NULL,
  server_time_utc TEXT NOT NULL,
  hora_local TEXT NOT NULL,
  tipo TEXT NOT NULL CHECK (tipo IN ('entrada','salida','comida_inicio','comida_fin')),
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  accuracy_m REAL,
  distance_m REAL,
  dentro_zona INTEGER NOT NULL DEFAULT 0,
  fuera_asignacion INTEGER NOT NULL DEFAULT 0,
  location_source TEXT NOT NULL CHECK (location_source IN ('gps','manual')),
  notas TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_punches_employee_date ON punches(employee_id, work_date);
CREATE INDEX IF NOT EXISTS idx_punches_date ON punches(work_date);

-- Correcciones auditadas: nada se borra sin rastro. Cada corrección guarda
-- el valor anterior, quién la hizo, cuándo y por qué.
CREATE TABLE IF NOT EXISTS corrections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  punch_id INTEGER NOT NULL REFERENCES punches(id),
  admin_id TEXT NOT NULL,
  campo TEXT NOT NULL,
  valor_anterior TEXT,
  valor_nuevo TEXT,
  motivo TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  role TEXT NOT NULL CHECK (role IN ('admin','worker')),
  employee_id INTEGER REFERENCES employees(id),
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
