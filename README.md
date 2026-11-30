# inpe-devsecops – Gestión y análisis de la población penitenciaria

Proyecto del curso **1ACB0002 – Arquitectura de Aplicaciones** (UPC, 2026-20).

## Entornos

| Entorno | Interfaz | API |
|---|---|---|
| **Producción** | https://inpe-frontend-prod.onrender.com | https://inpe-gestion-prod.onrender.com/health |
| **Desarrollo** | https://inpe-frontend-dev.onrender.com | https://inpe-gestion-penitenciaria.onrender.com/health |

Cada entorno tiene su propia base en MongoDB Atlas y sus propias credenciales; las contraseñas no están en el repositorio. `/health` informa el commit desplegado. Los servicios usan el plan gratuito de Render: tras 15 minutos sin uso se suspenden y la primera carga puede tardar alrededor de un minuto.

En agosto de 2026 las cárceles del Perú tenían **107,126 internos para 41,764 plazas**: 65,362 personas por encima de la capacidad, es decir, **157 % de sobrepoblación** (INPE, Informe Estadístico de agosto de 2026). En enero de 2025 la cifra era de 139 %: la capacidad no creció y todo el aumento es población. inpe-devsecops ayuda a redistribuir con criterio: calcula la sobrepoblación de los 69 establecimientos en tiempo real, recomienda destinos de traslado con un motor explicable, gestiona el flujo de traslado con segregación de funciones, genera alertas por umbral y proyecta cuándo cada establecimiento alcanzará el nivel crítico. La seguridad es transversal en todo el ciclo de vida (Secure SDLC / DevSecOps).

## Stack (MERN + TypeScript)

| Capa | Tecnología |
|---|---|
| Frontend | React 18 + Vite + TypeScript, React Router, TanStack Query, Recharts |
| Backend | Node.js + Express + TypeScript, Mongoose, Zod |
| Base de datos | MongoDB (Atlas en la nube; validadores `$jsonSchema`, índices únicos parciales) |
| Seguridad | Argon2id, JWT de 15 min con sesiones revocables, segundo factor TOTP (RFC 6238) para el administrador central, AES-256-GCM, Helmet, rate limiting |
| CI/CD | GitHub Actions, Docker, Render |
| DevSecOps | Semgrep (SAST), ESLint security, Gitleaks, npm audit + Dependabot, SBOM CycloneDX, OWASP ZAP (DAST) |

## Qué hace (requerimientos del Trabajo Final)

| Módulo | Requerimientos | Dónde |
|---|---|---|
| Ficha mínima del interno, catálogo de establecimientos | RF-01 a RF-03 | `backend/src/modulos/internos`, `.../establecimientos` |
| Ocupación, hacinamiento por establecimiento y por oficina regional, serie histórica | RF-04 a RF-06 | `.../establecimientos/metricas.ts`, `.../dashboard` |
| Alertas Atención / Severo / Crítico / Prospectiva, sin duplicados; proyección lineal | RF-07 a RF-10 | `.../alertas`, `.../proyeccion` |
| Solicitud con causal del art. 159 y fundamento obligatorio | RF-11 a RF-13 | `.../traslados` |
| Motor de recomendación: condiciones obligatorias + puntaje ponderado explicable | RF-14 a RF-19 | `.../traslados/motor.ts` |
| Decisión con segregación de funciones y ejecución que actualiza la ocupación | RF-20 a RF-24 | `.../traslados/servicio.ts` |
| Auditoría de solo inserción con valor anterior y nuevo | RF-25 | `backend/src/lib/auditoria.ts` |

Roles (Tabla 8 del informe): **administrador central** (nacional), **responsable regional** (su oficina regional), **director de establecimiento** (su establecimiento) y **auditor** (nacional, solo lectura). El servidor verifica rol y ámbito en cada petición; la interfaz solo oculta lo que el rol no puede usar.

## Estructura

```
backend/
  src/dominio/        catálogos (roles, clasificaciones, causales del art. 159, severidades)
  src/modelos/        esquemas de Mongoose (Tabla 15 del informe)
  src/modulos/        auth, establecimientos, internos, traslados (motor), alertas, proyeccion, dashboard, parametros
  src/seguridad/      autenticación y ámbito, cifrado, rechazo de operadores NoSQL
  src/db/             migraciones versionadas, seed y datos oficiales del INPE
  tests/              unitarias (motor, proyección, alertas, cifrado) e integración con MongoDB real
frontend/             SPA React con vistas por rol
docs/                 API, modelo de datos y datos de referencia del INPE
scripts/              arranque automático de la API en Windows (tarea programada)
.github/              pipeline, Dependabot y plantilla de pull request
```

## Ejecutar en local

Requisitos: Node.js 22 o superior y MongoDB 7 o superior (local o Atlas).

```bash
# 1. Backend
cd backend
cp .env.example .env        # completar JWT_SECRET, DATA_KEY y SEED_PASSWORD (ver comentarios)
npm install
npm run seed                # BORRA y recrea la base: migraciones + datos (solo desarrollo)
npm run dev                 # http://localhost:3000/health

# 2. Frontend (otra terminal)
cd frontend
npm install
npm run dev                 # http://localhost:5173
```

Usuarios de prueba (todos con la contraseña de `SEED_PASSWORD`): `admin.central` y `admin.central2` (dos centrales, para decidir solicitudes ajenas), `auditor`, `regional.<oficina>` (`regional.lima`, `regional.norte`, `regional.sur-oriente`…) y `director.<código>` (`director.ep-lurigancho`, `director.ep-tacna`…).

El token vive solo en memoria del navegador (no en `localStorage`): al recargar la página hay que volver a iniciar sesión. Es una decisión de seguridad frente a XSS.

## Identidad visual y navegación

La interfaz usa la identidad propia **Vigía Territorial**: azul institucional y petróleo, fondo claro y ámbar/rojo para alertas. El símbolo se dibuja en `frontend/src/componentes/MarcaSistema.tsx`; no utiliza el logotipo oficial del INPE.

Para conservar la identidad en las pantallas nuevas, reutilicen los componentes de `frontend/src/componentes/Comunes.tsx` y las variables de `frontend/src/estilos/global.css` (`--acento`, `--fondo`, `--texto`, `--aviso`, `--peligro` y `--critico`). El `Layout` define las opciones visibles por rol; esos filtros son solo de presentación: cada operación debe seguir protegida y limitada por ámbito en la API.

## Datos

- **Reales**: capacidad y población de los 69 establecimientos en enero de 2025 y enero de 2026 (Anexo 06 del Informe Estadístico del INPE). El panel cuadra exactamente con el corte de enero de 2026: 41,764 plazas, 103,717 internos y 148.34 % de sobrepoblación. Ver `docs/datos-inpe/`. (El informe usa el corte más reciente, agosto de 2026, con 157 %; los datos de la demostración conservan el de enero de 2026.)
- **Interpolados**: los once cortes mensuales entre ambos informes (marcados `interpolado: true`), para que la proyección tenga una serie que ajustar.
- **Estimados**: techo de seguridad, regímenes admitidos, programas por fase y proporción de alto riesgo de cada establecimiento (el INPE no los publica; son editables por el administrador central).
- **Ficticios**: usuarios y fichas de internos (`dato_ficticio: true`). La ficha no tiene nombres, documentos, datos de salud ni de familiares (RNF-08); la colección rechaza esos campos incluso a nivel de base de datos.

## Pruebas

`npm test` en `backend/` ejecuta 101 pruebas en 7 suites (cobertura: 87.6 % de sentencias, 91.5 % de líneas y 67.4 % de ramas), con una compuerta de cobertura en `jest.config.js` que impide que baje; `npm test` en `frontend/` ejecuta 7 pruebas con Vitest. Las de integración crean bases desechables `inpe_test_*` en `MONGODB_URI_TEST` (por defecto `mongodb://127.0.0.1:27017`); en el CI corre un servicio `mongo:7`.

| Caso del informe | Prueba |
|---|---|
| Exactitud frente al INPE y panel en menos de 2 s (RNF-14, RNF-15) | `tests/integracion/flujo.test.ts` |
| Motor: descartes con motivo, ranking y ejemplo de la Tabla 12 (0.770 / 0.720) | `tests/unitarias/motor.test.ts` |
| Alertas sin duplicados, cambio de severidad y prospectiva | `tests/unitarias/proyeccion-alertas.test.ts`, `flujo.test.ts` |
| Autoaprobación bloqueada en la API **y** en el validador de la colección | `flujo.test.ts` |
| Acceso fuera del ámbito (403 auditado en establecimientos; 404 auditado en fichas de internos), token alterado o revocado, bloqueo tras 5 intentos | `tests/integracion/seguridad.test.ts` |
| Inyección NoSQL y minimización de datos | `seguridad.test.ts` |
| Auditoría inalterable | `seguridad.test.ts` |
| Segundo factor TOTP: vectores del RFC 6238, anti-repetición y bloqueo por códigos fallidos | `tests/unitarias/totp.test.ts`, `seguridad.test.ts` |
| Usuario desactivado o sesión revocada ya no entra (RNF-04) | `seguridad.test.ts` |
| Prueba de carga del panel y las fichas (RNF-15, RNF-16), fuera del CI | `scripts/prueba-carga.mjs` → `docs/pruebas/` |

## Pipeline

Cada push ejecuta: lint, build y pruebas (con MongoDB) → Semgrep → Gitleaks → npm audit → inventario SBOM (CycloneDX, artefacto de cada ejecución) → imagen Docker. Al integrar en `main`, además: despliegue a DEV → smoke test → OWASP ZAP → despliegue a PROD. Son 4 servicios en Render (API y frontend, en DEV y en PROD), con Auto-Deploy apagado: solo despliega el pipeline mediante Deploy Hooks guardados como secretos de GitHub.

| Servicio | Secreto (deploy hook) | Variable (URL pública) |
|---|---|---|
| API de Desarrollo | `RENDER_DEPLOY_HOOK_DEV` | `DEV_URL` |
| Frontend de Desarrollo | `RENDER_DEPLOY_HOOK_FRONT_DEV` | `FRONT_DEV_URL` |
| API de Producción | `RENDER_DEPLOY_HOOK_PROD` | `PROD_URL` |
| Frontend de Producción | `RENDER_DEPLOY_HOOK_FRONT_PROD` | `FRONT_PROD_URL` |

El smoke test (`scripts/smoke-test.sh`) espera hasta que la API (`/health`) y la página (`<meta name="version">`) informen el commit recién integrado; si no llega o la página no carga, el pipeline se corta y no pasa al siguiente ambiente. Render entrega ese commit en `RENDER_GIT_COMMIT`.

## Origen

Este repositorio fusiona dos líneas de trabajo del equipo: la base MERN con los controles de seguridad y el pipeline (TB1), y la plataforma de cupos y traslados desarrollada con DeepSeek sobre PostgreSQL (motor de recomendación, alertas, proyecciones e interfaz). Toda la funcionalidad de esta última se portó a MongoDB siguiendo el diseño del Trabajo Parcial.

## Equipo

Brandon Zevallos (líder) · Kelly · Matias · Mathias. Favio integró el equipo hasta el 27/11/2026 (traslados e indicadores); su trabajo quedó integrado en `main`. Flujo de trabajo en [CONTRIBUTING.md](CONTRIBUTING.md) y política de seguridad en [SECURITY.md](SECURITY.md).

> Los usuarios y las fichas de internos de este repositorio son **ficticios**.
