# Control de Asistencia — versión COMPLETA (servidor + base de datos)

Para ~300 empleados en México. Registro electrónico de jornada, LFT art. 132
frac. XXXIV (reglas de la STPS en vigor el 1 de enero de 2027).

**Esta es la versión que sí guarda de verdad y se comparte entre celulares.**
A diferencia de la v3 estática (solo página, sin servidor), aquí el
administrador, el personal, los centros y los registros viven en la base de
datos del servidor. Lo que el admin da de alta en su celular, el trabajador
lo ve en el suyo. Al cerrar y reabrir, todo sigue ahí.

> No es asesoría legal: el borrador del acuerdo por escrito y los montos de
> multa los debe revisar tu contador o abogado antes de usarlos.

## Qué hace

- **2 roles:** Administrador (PIN de admin, crea su PIN la primera vez) y
  Trabajador (número de empleado + PIN, solo ve Checar, no ve a otros).
- **Checar:** Entrada, Salida, Comida inicio/fin. Hora del **servidor** en
  America/Mexico_City, no el reloj del celular. GPS obligatorio, con captura
  manual siempre visible (botones +/− para el signo menos; en México la
  longitud lleva menos, ej. -99.17), botón **Actualizar automáticamente**
  (watchPosition) y panel de ayuda por caso (WhatsApp, dentro de app,
  iPhone, Android) cuando el permiso está denegado.
- **Varios centros:** cada uno con nombre, dirección, latitud, longitud,
  radio propio (150 m por defecto) y activo/inactivo. Asignación de uno o
  varios centros por trabajador. Al checar valida contra los centros
  asignados, detecta el más cercano, marca dentro/fuera de zona y
  **Fuera de asignación** si checa en un centro activo que no le toca.
  Centro General como respaldo si no tiene asignación.
- **Personal:** alta individual con PIN obligatorio (4-6 dígitos),
  edición de PIN e importación CSV con las 7 columnas exactas
  `Numero,Nombre,Puesto,Departamento,Telefono,PIN,Centros`
  (Centros separados por punto y coma; crea los centros que falten).
- **Hoy, Historial y Reporte:** resumen del día, historial con
  correcciones auditadas (quién corrigió, cuándo y por qué; nada se
  borra sin rastro) y reporte por periodo con exportación CSV en formato
  A–L (Fecha, Hora servidor, Número, Nombre, Departamento, Tipo,
  Latitud, Longitud, Precisión, Distancia, Dentro/Fuera, Centro, Notas)
  listo para pegar en Google Sheets **Control de Asistencia - Registros LFT**.
- **iPhone:** app web, se instala desde Safari → Compartir → Añadir a
  pantalla de inicio. Queda como app con su icono.

## Stack

- Backend: Node.js 22+ + Express. Sin frameworks pesados en el frontend
  (HTML + CSS + JS plano, móvil primero).
- Base de datos: **SQLite local** (`node:sqlite`, incluido en Node 24, sin
  dependencias nativas) y **Postgres en producción** (`DATABASE_URL`).
  El esquema está en `schema.sql` (dialecto SQLite); `db.js` aplica el DDL
  equivalente en Postgres. Migraciones: `db.migrate()` al arrancar.
- Seguridad: PINs hasheados con bcryptjs (10 rondas), nunca en texto plano.
  Sesiones con token opaco en BD, expiran en 12 h. Secretos solo por
  variables de entorno (ver `.env.example`).

## Probar en local

```bash
cd repo-completo
npm install
cp .env.example .env   # opcional; sin .env usa SQLite en ./data/asistencia.db
# Para probar con el catálogo demo, deja SEED_DEMO=true (así viene).
# Para NO sembrar demo: SEED_DEMO=false
node server.js
# Abrir http://localhost:3000/
```

- **Admin:** entra como Administrador → crea tu PIN la primera vez.
  O pon `ADMIN_PIN=123456` en el `.env` antes de arrancar (solo la
  primera vez; se guarda hasheado).
- **Demo (solo desarrollo):** trabajador 101 / PIN 1234, 102 / 2345,
  103 / 3456; centros Centro General y Sucursal Sur.
  **Bórralos antes de usarlo en serio** (ponlos inactivos en Personal /
  Centros o usa una base limpia con `SEED_DEMO=false`).
- **Checar:** entra como trabajador 101, toca «Obtener mi ubicación»
  (en localhost el GPS puede fallar: usa la captura manual
  19.4375, -99.1748) y registra una Entrada. Debe marcar Centro General,
  dentro de zona. En Hoy y en Reporte debe aparecer el registro.
- **Prueba de que sí se comparte:** abre la app en otro navegador o
  celular contra el mismo servidor, da de alta a un trabajador como
  admin y entra como ese trabajador: debe reconocerlo. Cierra y reabre:
  todo sigue ahí (a diferencia de la v3).
- Salud del servidor: `GET /api/health`.

## Desplegar gratis

### Opción A — Render (recomendada, todo junto)
1. Sube este repo a GitHub (privado está bien).
2. En [Render](https://render.com) → New → **Blueprint** → elige el repo.
   El `render.yaml` crea el Web Service + la base Postgres gratis.
3. En el servicio web, en Environment, pon `ADMIN_PIN` con un PIN de
   4-6 dígitos (solo la primera vez) y confirma `SEED_DEMO=false`
   para producción.
4. Deploy. Te da un link `https://control-asistencia-xxxx.onrender.com`.
   **Ese link es el que mandas por WhatsApp.** Es HTTPS, por eso el GPS sí funciona.
   > El plan gratis de Render duerme el servicio si nadie lo usa ~15 min;
   > la primera checada del día puede tardar ~30-60 s en despertar. Si eso
   > molesta, sube a un plan de pago o usa Railway.

### Opción B — Railway
1. Sube el repo a GitHub.
2. En [Railway](https://railway.app) → New Project → Deploy from GitHub.
3. Add → Database → Postgres. En el servicio web, en Variables, pega la
   `DATABASE_URL` que te da Railway (Reference variable) y pon
   `SESSION_SECRET` (un valor largo y aleatorio), `ADMIN_PIN` y
   `SEED_DEMO=false`.
4. Deploy. Railway te da el dominio `https://...up.railway.app`.

### Opción C — Frontend separado (Vercel/Netlify) + backend aparte
Solo si quieres separar: el frontend en `public/` se puede publicar en
Vercel o Netlify como sitio estático, pero **hay que cambiar en
`public/app.js` la base de la API** (hoy usa rutas relativas `/api/...`,
que solo funcionan si frontend y backend van en el mismo dominio).
Para 300 empleados, mejor usa la Opción A o B con todo junto.

## Variables de entorno

| Variable | Para qué | Ejemplo |
|---|---|---|
| `PORT` | Puerto (Render/Railway lo ponen solos) | `3000` |
| `NODE_ENV` | `development` / `production` | `production` |
| `DATABASE_URL` | Postgres en producción. Vacío = SQLite local | `postgres://usuario:clave@host:5432/asistencia` |
| `DB_PATH` | Ruta del SQLite local | `./data/asistencia.db` |
| `ADMIN_PIN` | PIN inicial del admin, solo la primera vez (4-6 dígitos) | `123456` |
| `SESSION_SECRET` | Secreto para sesiones (largo y aleatorio) | ver `.env.example` |
| `SEED_DEMO` | `true` siembra el demo 101/102/103. En producción `false` | `false` |

Genera un secreto con:
```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

## Archivos

| Archivo | Qué es |
|---|---|
| `server.js` | API REST + autenticación + geocerca + reportes |
| `db.js` | Capa de BD (SQLite local / Postgres prod) y migraciones |
| `schema.sql` | Esquema canónico de la base |
| `public/index.html` | Pantallas login / Checar / Personal / Hoy / Historial / Centros / Reporte |
| `public/app.js` | Lógica del frontend (GPS, manual +/−, auto-actualizar, roles) |
| `public/style.css` | Estilos móvil primero |
| `plantilla_personal_300.csv` | Plantilla de importación (7 columnas, borrar las filas de ejemplo) |
| `render.yaml` | Blueprint de Render (web + Postgres gratis) |
| `Procfile` | Arranque para Railway / Heroku |
| `Dockerfile` | Imagen simple `node:24-alpine` |
| `.env.example` | Variables sin valores reales |
| `.gitignore` | No sube `.env`, `data/` ni `node_modules/` |

## API (resumen)

- `GET /api/health` · `GET /api/auth/status`
- `POST /api/auth/setup-admin` {pin} · `POST /api/auth/login-admin` {pin}
- `POST /api/auth/login-worker` {numero, pin} · `POST /api/auth/logout`
- `GET/POST/PUT /api/worksites` (admin) · `GET/POST/PUT /api/employees` (admin)
- `POST /api/employees/import-csv` {csv} (admin, 7 columnas exactas)
- `POST /api/punches` {tipo, lat, lng, accuracy, locationSource} (hora del servidor)
- `GET /api/today` · `GET /api/punches?from&to` · `PATCH /api/punches/:id` {tipo|notas, motivo} (audita)
- `GET /api/report?from&to` · `GET /api/report.csv?from&to`

## Si algo falla

- **GPS dice denegado aunque tienes permiso:** no lo abras desde
  WhatsApp ni desde la vista previa de Muse; abre el link directo en
  Safari o Chrome. En la página, el panel de permiso te da los pasos por
  caso. Como respaldo, la captura manual siempre está visible.
- **«Número no encontrado»:** ese trabajador no está dado de alta en
  ESTE servidor/base. Importa el CSV real o dalo de alta en Personal.
- **En Render la primera checada tarda:** el plan gratis duerme el
  servicio; espera ~1 min y vuelve a intentar.
- **Se me olvidó el PIN de admin:** con acceso al servidor, borra la fila
  de `admin_auth` en la base (o recrea la base) y vuelve a crear el PIN.
  No hay PIN maestro en el código, a propósito.
- **No subas el `.env` a Git:** ahí van los secretos. Si se filtró el
  `SESSION_SECRET`, cámbialo y todos tendrán que volver a entrar.

## Checklist antes de mandar el link a los 300

- [ ] Desplegado en Render/Railway con `SEED_DEMO=false` y base Postgres
- [ ] PIN de admin creado y apuntado aparte (no en el repo)
- [ ] Centros registrados con coordenadas y radio propio
- [ ] Catálogo demo (101, 102, 103) borrado o inactivo
- [ ] Piloto de 10 importado con la plantilla nueva (7 columnas) sin errores
- [ ] Prueba en 2 celulares: lo del admin lo ve el trabajador, y al cerrar y reabrir sigue todo
- [ ] 1 checada de entrada y 1 de salida probadas dentro de zona (GPS y manual)
- [ ] Reporte CSV exportado, abierto en Excel y filas A–L pegadas en la hoja
- [ ] Acuerdo por escrito revisado por contador/abogado
- [ ] Mensaje de WhatsApp con el link nuevo y fecha de arranque
