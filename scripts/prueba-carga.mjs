// Mide panel, indicadores y fichas en el entorno de Desarrollo.
// Usa solo Node 22: fetch y performance.now vienen incluidos.
// Hace una prueba secuencial del panel y rondas concurrentes sin superar el límite de la API.
// No imprime ni guarda la contraseña o el token, y rechaza URLs de Producción.
// Uso: CARGA_PASSWORD=<contraseña> node scripts/prueba-carga.mjs (en PowerShell, véase la guía).

const URL_DESARROLLO = 'https://inpe-gestion-penitenciaria.onrender.com';
const CARGA_URL = (process.env.CARGA_URL || URL_DESARROLLO).replace(/\/+$/, '');
const CARGA_USUARIO = process.env.CARGA_USUARIO || 'auditor';
const CARGA_PASSWORD = process.env.CARGA_PASSWORD;

const CONCURRENCIA = 20;
const INTERVALO_RONDA_MS = 5_000;
const DURACION_CONCURRENCIA_MS = 2 * 60_000;
const RONDAS = DURACION_CONCURRENCIA_MS / INTERVALO_RONDA_MS;
const MAX_CALENTAMIENTO_MS = 2 * 60_000;
const ESPERA_CALENTAMIENTO_MS = 5_000;
const LIMITE_PANEL_MS = 2_000;
const LIMITE_P95_MS = 500;

const RUTAS_CONCURRENTES = [
  ...Array.from({ length: 10 }, () => ({ nombre: 'Fichas', ruta: '/api/internos?porPagina=25' })),
  ...Array.from({ length: 10 }, () => ({ nombre: 'Indicadores', ruta: '/api/panel' })),
];

function exigir(condicion, mensaje) {
  if (!condicion) throw new Error(mensaje);
}

function esperar(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function fechaLocal() {
  const ahora = new Date();
  const dos = (n) => String(n).padStart(2, '0');
  return `${ahora.getFullYear()}-${dos(ahora.getMonth() + 1)}-${dos(ahora.getDate())}`;
}

function fechaHoraLocal() {
  return new Date().toLocaleString('es-PE', { timeZone: 'America/Lima', timeZoneName: 'short' });
}

function estadisticas(muestras) {
  const tiempos = muestras.map((muestra) => muestra.ms).sort((a, b) => a - b);
  if (tiempos.length === 0) {
    return { cantidad: 0, minimo: null, mediana: null, p95: null, maximo: null, errores: 0 };
  }

  const medio = Math.floor(tiempos.length / 2);
  const mediana = tiempos.length % 2 === 0
    ? (tiempos[medio - 1] + tiempos[medio]) / 2
    : tiempos[medio];
  const posicionP95 = Math.ceil(0.95 * tiempos.length) - 1;

  return {
    cantidad: tiempos.length,
    minimo: tiempos[0],
    mediana,
    p95: tiempos[posicionP95],
    maximo: tiempos[tiempos.length - 1],
    errores: muestras.filter((muestra) => muestra.estado !== 200 || !muestra.datosValidos).length,
  };
}

function formatoMs(valor) {
  return valor === null ? '-' : `${valor.toFixed(1)} ms`;
}

function filaTabla(nombre, datos) {
  return `| ${nombre} | ${datos.cantidad} | ${formatoMs(datos.minimo)} | ${formatoMs(datos.mediana)} | ${formatoMs(datos.p95)} | ${formatoMs(datos.maximo)} | ${datos.errores} |`;
}

async function calentar() {
  const inicio = performance.now();
  let ultimaFalla = 'sin respuesta';

  while (performance.now() - inicio < MAX_CALENTAMIENTO_MS) {
    try {
      const respuesta = await fetch(`${CARGA_URL}/health`, { signal: AbortSignal.timeout(30_000) });
      if (respuesta.status === 200) {
        const salud = await respuesta.json();
        return { version: salud.version ?? 'no informada', salud };
      }
      ultimaFalla = `HTTP ${respuesta.status}`;
    } catch (error) {
      ultimaFalla = error.name === 'TimeoutError' ? 'tiempo de espera agotado' : 'error de conexión';
    }

    console.log(`Calentando Desarrollo: ${ultimaFalla}; volveré a consultar /health en 5 segundos.`);
    await esperar(ESPERA_CALENTAMIENTO_MS);
  }

  throw new Error(`Desarrollo no respondió HTTP 200 en 2 minutos (${ultimaFalla}).`);
}

async function iniciarSesion() {
  const respuesta = await fetch(`${CARGA_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: CARGA_USUARIO, password: CARGA_PASSWORD }),
    signal: AbortSignal.timeout(30_000),
  });

  if (respuesta.status !== 200) {
    if (respuesta.status === 401) throw new Error('Credenciales inválidas. No reintentar más de dos veces.');
    throw new Error(`El inicio de sesión falló con HTTP ${respuesta.status}.`);
  }

  const sesion = await respuesta.json();
  exigir(typeof sesion.token === 'string', 'La API no devolvió un token de sesión.');
  exigir(sesion.usuario?.rol === 'AUDITOR', 'La cuenta debe tener rol AUDITOR para aplicar mínimo privilegio.');
  return sesion.token;
}

async function pedir(token, ruta) {
  const inicio = performance.now();
  let estado = 0;
  let datosValidos = true;
  try {
    const respuesta = await fetch(`${CARGA_URL}${ruta}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(30_000),
    });
    estado = respuesta.status;
    if (ruta === '/api/panel' && estado === 200) {
      try {
        const panel = await respuesta.json();
        datosValidos = panel.totales?.establecimientos === 69;
      } catch {
        datosValidos = false;
      }
    } else {
      await respuesta.arrayBuffer();
    }
  } catch {
    // Registrar errores de red sin mostrar mensajes que puedan incluir datos de la solicitud.
  }
  return { ms: performance.now() - inicio, estado, datosValidos };
}

async function probarPanel(token) {
  const muestras = [];
  for (let i = 0; i < 5; i++) {
    muestras.push(await pedir(token, '/api/panel'));
  }
  return muestras;
}

async function probarConcurrencia(token) {
  const muestras = [];
  let rondasRealizadas = 0;
  let invalidaPor429 = false;

  for (let ronda = 0; ronda < RONDAS; ronda++) {
    const inicioRonda = performance.now();
    const grupo = await Promise.all(RUTAS_CONCURRENTES.map(({ nombre, ruta }) => (
      pedir(token, ruta).then((muestra) => ({ ...muestra, nombre, ronda: ronda + 1 }))
    )));
    muestras.push(...grupo);
    rondasRealizadas++;

    if (grupo.some((muestra) => muestra.estado === 429)) {
      invalidaPor429 = true;
      console.log(`Se recibió HTTP 429 en la ronda ${ronda + 1}; detengo la carga para proteger la API.`);
      break;
    }

    const transcurrido = performance.now() - inicioRonda;
    if (ronda < RONDAS - 1 && transcurrido < INTERVALO_RONDA_MS) {
      await esperar(INTERVALO_RONDA_MS - transcurrido);
    }
  }

  return { muestras, rondasRealizadas, invalidaPor429 };
}

function veredicto(estadisticasPorRuta, hubo429, maximoPanel) {
  if (hubo429) return 'INVÁLIDA';
  return estadisticasPorRuta.p95 !== null
    && estadisticasPorRuta.p95 < LIMITE_P95_MS
    && estadisticasPorRuta.errores === 0
    && maximoPanel < LIMITE_PANEL_MS
    ? 'CUMPLE'
    : 'NO CUMPLE';
}

async function guardarReporte(reporte) {
  const { mkdir, writeFile } = await import('node:fs/promises');
  const { resolve } = await import('node:path');
  const rutaReporte = resolve('docs', 'pruebas', `prueba-carga-${fechaLocal()}.md`);
  await mkdir(resolve('docs', 'pruebas'), { recursive: true });

  const tabla = [
    '| Endpoint | Cantidad | Mínimo | Mediana (p50) | p95 | Máximo | Errores HTTP/red |',
    '|---|---:|---:|---:|---:|---:|---:|',
    filaTabla('Fichas (concurrencia)', reporte.fichas),
    filaTabla('Indicadores (concurrencia)', reporte.indicadores),
    filaTabla('Total concurrente', reporte.total),
  ].join('\n');

  const detallePanel = reporte.panelSecuencial.map((muestra, indice) => (
    `- Llamada ${indice + 1}: ${formatoMs(muestra.ms)} (HTTP ${muestra.estado || 'error'})`
  )).join('\n');

  const contenido = [
    '# Reporte de prueba de carga',
    '',
    `- Fecha y hora: ${reporte.fechaHora}`,
    `- URL probada: ${reporte.url}`,
    `- Versión de Desarrollo (/health): ${reporte.version}`,
    `- Usuario: ${reporte.usuario}`,
    `- Rol: ${reporte.rol}`,
    `- Plan: 20 usuarios simulados, una ronda cada 5 segundos, hasta 2 minutos (${reporte.rondas} rondas; ${reporte.solicitudes} solicitudes concurrentes).`,
    `- Límite: 240 solicitudes por minuto durante la concurrencia, menor que el límite de 300 por minuto.`,
    '',
    '## Resultados de concurrencia',
    '',
    tabla,
    '',
    '## Panel nacional: cinco consultas secuenciales',
    '',
    detallePanel,
    `- Máximo: ${formatoMs(reporte.maximoPanel)} (criterio: menor de 2000 ms)`,
    '',
    '## Veredictos',
    '',
    `- Criterio 1 — 20 usuarios concurrentes, fichas e indicadores: **${reporte.criterio1}**`,
    `- Criterio 2 — panel nacional para 69 establecimientos, máximo menor de 2 s: **${reporte.criterio2}**`,
    '',
    '## Limitaciones',
    '',
    '- Render gratis usa CPU compartida y puede dormir el servicio; el arranque en frío no se incluye tras el calentamiento.',
    '- La latencia de red desde Lima (~0.24 s por petición) forma parte del tiempo medido.',
    '- La prueba se origina en una sola IP; no representa la distribución de red de usuarios reales.',
    '- Se usa una sesión del rol AUDITOR para todas las solicitudes, por mínimo privilegio.',
    '- No se cambió ni se desactivó el rate limit.',
    '',
    '## Cálculo del percentil 95',
    '',
    'Se ordenan los tiempos y se toma la posición `ceil(0.95 × n) − 1` usando índice desde cero. Por ejemplo, para 20 tiempos ordenados de 100 a 119 ms, `ceil(0.95 × 20) − 1 = 18`; el p95 es el elemento de índice 18, es decir, 118 ms.',
    '',
  ].join('\n');

  await writeFile(rutaReporte, contenido, { encoding: 'utf8', flag: 'w' });
  return rutaReporte;
}

async function main() {
  exigir(!CARGA_URL.toLowerCase().includes('prod'), 'Por seguridad, esta prueba se niega a ejecutarse contra una URL que contiene "prod".');
  exigir(Boolean(CARGA_PASSWORD), 'Falta CARGA_PASSWORD. Configúrala en la terminal sin compartirla por chat.');
  exigir(Number.isFinite(RONDAS) && RONDAS === 24, 'La configuración de duración debe producir 24 rondas.');

  console.log(`Entorno de Desarrollo: ${CARGA_URL}`);
  console.log('Calentamiento: esperaré hasta 2 minutos a que /health responda HTTP 200. No se medirá ese tiempo.');
  const salud = await calentar();
  console.log(`Desarrollo está listo. Versión desplegada: ${salud.version}`);

  console.log(`Iniciando sesión una vez como ${CARGA_USUARIO}.`);
  const token = await iniciarSesion();
  delete process.env.CARGA_PASSWORD;

  console.log('Criterio 2: mediré 5 llamadas secuenciales al panel nacional.');
  const panelSecuencial = await probarPanel(token);
  const maximoPanel = Math.max(...panelSecuencial.map((muestra) => muestra.ms));
  const erroresPanel = panelSecuencial.filter((muestra) => muestra.estado !== 200 || !muestra.datosValidos).length;
  const hubo429Panel = panelSecuencial.some((muestra) => muestra.estado === 429);

  const correctoPanel = panelSecuencial.every((muestra) => muestra.estado === 200 && muestra.datosValidos)
    && maximoPanel < LIMITE_PANEL_MS;
  const criterio2 = hubo429Panel ? 'INVÁLIDA' : correctoPanel ? 'CUMPLE' : 'NO CUMPLE';

  console.log(`Panel: máximo ${maximoPanel.toFixed(1)} ms; ${erroresPanel} errores HTTP/red.`);
  console.log('Criterio 1: hasta 24 rondas, cada una con 20 solicitudes simultáneas; no se harán rondas superpuestas.');
  const concurrente = await probarConcurrencia(token);

  const fichas = estadisticas(concurrente.muestras.filter((muestra) => muestra.nombre === 'Fichas'));
  const indicadores = estadisticas(concurrente.muestras.filter((muestra) => muestra.nombre === 'Indicadores'));
  const total = estadisticas(concurrente.muestras);
  const hubo429 = hubo429Panel || concurrente.invalidaPor429;
  const criterio1 = hubo429
    ? 'INVÁLIDA'
    : [fichas, indicadores, total].every((resultado) => (
      resultado.cantidad > 0 && resultado.p95 < LIMITE_P95_MS && resultado.errores === 0
    ))
      ? 'CUMPLE'
      : 'NO CUMPLE';

  const reporte = {
    fechaHora: fechaHoraLocal(),
    url: CARGA_URL,
    version: salud.version,
    usuario: CARGA_USUARIO,
    rol: 'AUDITOR',
    rondas: concurrente.rondasRealizadas,
    solicitudes: concurrente.muestras.length,
    panelSecuencial,
    maximoPanel,
    fichas,
    indicadores,
    total,
    criterio1,
    criterio2,
  };

  console.log('');
  console.log('| Endpoint | Cantidad | Mínimo | Mediana (p50) | p95 | Máximo | Errores |');
  console.log('|---|---:|---:|---:|---:|---:|---:|');
  console.log(filaTabla('Fichas', fichas));
  console.log(filaTabla('Indicadores', indicadores));
  console.log(filaTabla('Total', total));
  console.log('');
  console.log(`Criterio 1 — 20 concurrentes: ${criterio1}`);
  console.log(`Criterio 2 — panel, máximo ${maximoPanel.toFixed(1)} ms: ${criterio2}`);
  if (hubo429) console.log('La ejecución es INVÁLIDA porque hubo HTTP 429; hay que reducir el ritmo antes de repetir.');

  const archivoReporte = await guardarReporte(reporte);
  console.log(`Reporte guardado en ${archivoReporte}`);

  if (criterio1 !== 'CUMPLE' || criterio2 !== 'CUMPLE') process.exitCode = 1;
}

main().catch((error) => {
  console.error(`Prueba detenida: ${error.message}`);
  process.exitCode = 1;
});
