import mongoose from 'mongoose';
import request from 'supertest';
import { Alerta, Auditoria, DecisionTraslado, Establecimiento, EvaluacionDestino, Interno } from '../../src/modelos';
import { evaluarAlertas } from '../../src/modulos/alertas/servicio';
import { cerrarBase, iniciarSesion, nuevaApp, prepararBase } from './entorno';

const app = nuevaApp();
let central: string;
let central2: string;
let regionalLima: string;
let auditor: string;
let directorLurigancho: string;

beforeAll(async () => {
  await prepararBase('flujo');
  [central, central2, regionalLima, auditor, directorLurigancho] = await Promise.all(
    ['admin.central', 'admin.central2', 'regional.lima', 'auditor', 'director.ep-lurigancho'].map((u) => iniciarSesion(app, u)),
  );
});
afterAll(cerrarBase);

describe('Panel e indicadores (RF-04, RF-05, RNF-14, RNF-15)', () => {
  it('coincide exactamente con el Informe Estadístico del INPE de enero 2026', async () => {
    const r = await request(app).get('/api/panel').set('Authorization', central).expect(200);
    expect(r.body.totales).toMatchObject({ capacidad: 41_764, poblacion: 103_717, sobrepoblacion: 61_953, hacinamientoPct: 148.34, establecimientos: 69 });
    expect(r.body.masHacinados[0]).toMatchObject({ id: 'EP-TACNA', hacinamientoPct: 438.29, nivel: 'CRITICO' });
    expect(r.body.porOficina).toHaveLength(8);
    expect(r.body.serie).toHaveLength(13);
  });

  it('calcula el panel nacional en menos de dos segundos', async () => {
    const inicio = Date.now();
    await request(app).get('/api/panel').set('Authorization', central).expect(200);
    expect(Date.now() - inicio).toBeLessThan(2000);
  });

  it('el responsable regional ve solo los indicadores de su oficina', async () => {
    const r = await request(app).get('/api/panel').set('Authorization', regionalLima).expect(200);
    expect(r.body.porOficina).toEqual([expect.objectContaining({ oficinaId: 'LIMA' })]);
    expect(r.body.totales.establecimientos).toBe(18);
  });

  it('expone la serie histórica y la proyección con horizonte y supuesto (RF-06, RF-10)', async () => {
    const serie = await request(app).get('/api/establecimientos/EP-LURIGANCHO/serie').set('Authorization', central).expect(200);
    expect(serie.body).toHaveLength(13);
    expect(serie.body[0]).toMatchObject({ corte: '2025-01', poblacion: 9581, interpolado: false });
    const p = await request(app).get('/api/establecimientos/EP-LURIGANCHO/proyeccion').set('Authorization', central).expect(200);
    expect(p.body).toMatchObject({ escenario: 'EN_RIESGO', horizonte: { cortes: 12 } });
    expect(p.body.supuesto).toMatch(/mínimos cuadrados/);
  });
});

describe('Indicadores de sobrepoblacion por rol y por corte (RF-04 a RF-06, RNF-14)', () => {
  const r2 = (v: number) => Math.round(v * 100) / 100;
  const formula = (poblacion: number, capacidad: number) => r2(((poblacion - capacidad) / capacidad) * 100);

  it('cada porcentaje del panel coincide con la formula del informe recalculada a mano', async () => {
    const r = await request(app).get('/api/panel').set('Authorization', central).expect(200);
    expect(r.body.masHacinados.length).toBeGreaterThan(0);
    for (const e of r.body.masHacinados) expect(e.hacinamientoPct).toBe(formula(e.poblacion, e.capacidad));
    for (const o of r.body.porOficina) expect(o.hacinamientoPct).toBe(formula(o.poblacion, o.capacidad));
    expect(r.body.totales.hacinamientoPct).toBe(formula(r.body.totales.poblacion, r.body.totales.capacidad));
  });

  it('un director solo ve los indicadores de su establecimiento', async () => {
    const r = await request(app).get('/api/panel').set('Authorization', directorLurigancho).expect(200);
    expect(r.body.totales.establecimientos).toBe(1);
    expect(r.body.porOficina).toHaveLength(1);
    expect(r.body.masHacinados).toHaveLength(1);
    expect(r.body.masHacinados[0].id).toBe('EP-LURIGANCHO');
    expect(r.body.totales.poblacion).toBe(r.body.masHacinados[0].poblacion);
  });

  it('la serie historica de un establecimiento sale ordenada por fecha y sin cortes repetidos', async () => {
    const r = await request(app).get('/api/establecimientos/EP-LURIGANCHO/serie').set('Authorization', central).expect(200);
    const cortes: string[] = r.body.map((p: { corte: string }) => p.corte);
    expect(cortes).toEqual([...cortes].sort());
    expect(new Set(cortes).size).toBe(cortes.length);
  });
});

describe('Alertas (RF-07 a RF-09)', () => {
  it('genera alertas al cargar los datos y no las duplica al reevaluar', async () => {
    const antes = await Alerta.countDocuments({ vigente: true });
    expect(antes).toBeGreaterThan(40);
    const r = await request(app).post('/api/alertas/evaluar').set('Authorization', central).expect(200);
    expect(r.body).toEqual({ creadas: 0, actualizadas: 0, resueltas: 0 });
    expect(await Alerta.countDocuments({ vigente: true })).toBe(antes);
  });

  it('el índice único parcial impide una segunda alerta vigente para la misma condición', async () => {
    const a = await Alerta.findOne({ establecimiento_id: 'EP-TACNA', condicion: 'HACINAMIENTO', vigente: true }).lean();
    expect(a!.severidad).toBe('CRITICO');
    const { _id: _ignorado, ...copia } = a!;
    await expect(Alerta.create(copia)).rejects.toMatchObject({ code: 11000 });
  });

  it('al pasar de 95 % a 105 % de sobrepoblación crea o actualiza una alerta severa sin duplicarla', async () => {
    const establecimientoId = 'EP-ALERTA1';
    await Establecimiento.create({
      _id: establecimientoId, nombre: 'E.P. de prueba de alertas', oficina_id: 'LIMA', departamento: 'Lima',
      ubicacion: { latitud: -12.0464, longitud: -77.0428 }, capacidad_oficial: 100, poblacion_actual: 195,
      techo_seguridad: 'MEDIANA', regimenes_admitidos: ['MINIMA', 'MEDIANA'], genero_poblacion: 'MASCULINO',
      fases_tratamiento: ['ORDINARIO'], proporcion_alto_riesgo: 0.1, activo: true,
    });

    await evaluarAlertas([establecimientoId]);
    const actualizacion = await request(app).patch(`/api/establecimientos/${establecimientoId}/ocupacion`)
      .set('Authorization', central)
      .send({ poblacion: 205, motivo: 'Prueba de cambio del umbral de sobrepoblación' })
      .expect(200);
    expect(actualizacion.body).toEqual({ poblacion: 205, capacidad: 100 });

    const vigentes = await Alerta.find({ establecimiento_id: establecimientoId, condicion: 'HACINAMIENTO', vigente: true }).lean();
    expect(vigentes).toHaveLength(1);
    expect(vigentes[0]).toMatchObject({ severidad: 'SEVERO', estado: 'ACTIVA', valor_observado: 105 });
  });

  it('el director solo recibe alertas vigentes de su establecimiento', async () => {
    const r = await request(app).get('/api/alertas?soloVigentes=true&porPagina=100')
      .set('Authorization', directorLurigancho).expect(200);

    expect(r.body.datos.length).toBeGreaterThan(0);
    expect(r.body.datos.every((a: { establecimientoId: string }) => a.establecimientoId === 'EP-LURIGANCHO')).toBe(true);

    await request(app).get('/api/alertas?establecimientoId=EP-TACNA')
      .set('Authorization', directorLurigancho).expect(404);
    expect(await Auditoria.findOne({
      accion: 'CONSULTA_ALERTAS', entidad_id: 'EP-TACNA', resultado: 'DENEGADO', rol: 'DIRECTOR_ESTABLECIMIENTO',
    }).lean()).not.toBeNull();
  });

  it('el auditor no puede forzar la evaluación y el intento queda auditado', async () => {
    await request(app).post('/api/alertas/evaluar').set('Authorization', auditor).expect(403);
    expect(await Auditoria.findOne({
      accion: 'ACCESO_ALERTAS', entidad: 'alertas', resultado: 'DENEGADO', rol: 'AUDITOR',
    }).lean()).not.toBeNull();
  });

  it('cambiar un umbral queda auditado con valor anterior y nuevo, y reclasifica las alertas (RNF-13)', async () => {
    await request(app).patch('/api/parametros').set('Authorization', central)
      .send({ cambios: { umbral_critico: 450 }, motivo: 'Prueba de reclasificación de severidad' }).expect(200);
    const reg = await Auditoria.findOne({ accion: 'ACTUALIZAR_PARAMETRO', entidad_id: 'umbral_critico' }).lean();
    expect(reg).toMatchObject({ valor_anterior: 300, valor_nuevo: 450, usuario_id: 'USR-0001' });
    const r = await request(app).post('/api/alertas/evaluar').set('Authorization', central).expect(200);
    expect(r.body.actualizadas).toBeGreaterThan(0);
    expect((await Alerta.findOne({ establecimiento_id: 'EP-TACNA', condicion: 'HACINAMIENTO', vigente: true }).lean())!.severidad).toBe('SEVERO');
    await request(app).patch('/api/parametros').set('Authorization', central)
      .send({ cambios: { umbral_critico: 300 }, motivo: 'Restablece el valor por defecto' }).expect(200);
    await request(app).post('/api/alertas/evaluar').set('Authorization', central).expect(200);
  });

  it('rechaza pesos que no suman 1', async () => {
    const r = await request(app).patch('/api/parametros').set('Authorization', central)
      .send({ cambios: { peso_cupo: 0.9 }, motivo: 'Intento de favorecer el cupo' }).expect(422);
    expect(r.body.error).toMatch(/sumar 1/);
  });
});

describe('Catálogo de establecimientos (RF-02, RF-03, RNF-19)', () => {
  const nuevo = {
    nombre: 'E.P. de Prueba de Ica', oficinaId: 'LIMA', departamento: 'Ica', latitud: -14.07, longitud: -75.73,
    capacidad: 500, poblacion: 120, techoSeguridad: 'MEDIANA', regimenesAdmitidos: ['MINIMA', 'MEDIANA'],
    generoPoblacion: 'MASCULINO', fasesTratamiento: ['ORDINARIO', 'CONFIANZA'], proporcionAltoRiesgo: 0.1,
  };

  it('el central registra un establecimiento nuevo sin cambiar la estructura y queda en su serie', async () => {
    const r = await request(app).post('/api/establecimientos').set('Authorization', central).send(nuevo).expect(201);
    expect(r.body).toMatchObject({ id: 'EP-PRUEBAICA', cupoLibre: 380, nivel: null });
    const serie = await request(app).get(`/api/establecimientos/${r.body.id}/serie`).set('Authorization', central).expect(200);
    expect(serie.body).toEqual([expect.objectContaining({ poblacion: 120, capacidad: 500 })]);
    await request(app).post('/api/establecimientos').set('Authorization', regionalLima).send(nuevo).expect(403);
  });

  it('rechaza regímenes por encima del techo de seguridad y audita los cambios con valor anterior', async () => {
    await request(app).patch('/api/establecimientos/EP-PRUEBAICA').set('Authorization', central)
      .send({ regimenesAdmitidos: ['MAXIMA'] }).expect(422);
    await request(app).patch('/api/establecimientos/EP-PRUEBAICA').set('Authorization', central).send({ activo: false }).expect(200);
    const reg = await Auditoria.findOne({ accion: 'ACTUALIZAR_ESTABLECIMIENTO', entidad_id: 'EP-PRUEBAICA' }).lean();
    expect(reg).toMatchObject({ valor_anterior: { activo: true }, valor_nuevo: { activo: false } });
  });
});

describe('Flujo del traslado con segregación de funciones (RF-11 a RF-24)', () => {
  let internoLima: string;
  let solicitudId: string;

  beforeAll(async () => {
    internoLima = (await Interno.findOne({ establecimiento_id: 'EP-LURIGANCHO', situacion_juridica: 'SENTENCIADO' }).sort({ _id: 1 }).lean())!._id;
  });

  it('valida la causal del art. 159 y exige el fundamento (RF-12, RF-13)', async () => {
    const r1 = await request(app).post('/api/traslados').set('Authorization', regionalLima)
      .send({ internoId: internoLima, causal: 'CAPRICHO', fundamento: 'Fundamento suficientemente largo para la prueba' }).expect(400);
    expect(r1.body.detalles[0].mensaje).toMatch(/art\. 159/);
    await request(app).post('/api/traslados').set('Authorization', regionalLima).send({ internoId: internoLima, causal: 'HACINAMIENTO' }).expect(400);
  });

  it('el responsable regional no solicita traslados de internos de otra oficina', async () => {
    const otro = await Interno.findOne({ establecimiento_id: 'EP-TACNA' }).lean();
    await request(app).post('/api/traslados').set('Authorization', regionalLima)
      .send({ internoId: otro!._id, causal: 'HACINAMIENTO', fundamento: 'Intento fuera del ámbito regional asignado' }).expect(404, { error: 'Interno no encontrado', codigo: 'NO_ENCONTRADO' });
    expect(await Auditoria.exists({ accion: 'SOLICITAR_TRASLADO', resultado: 'DENEGADO', entidad_id: otro!._id })).toBeTruthy();
  });

  it('registra la solicitud y conserva la evaluación de todos los establecimientos (RF-11, RF-19)', async () => {
    const r = await request(app).post('/api/traslados').set('Authorization', regionalLima)
      .send({ internoId: internoLima, causal: 'HACINAMIENTO', fundamento: 'Lurigancho supera el 200 % de hacinamiento según el panel.' }).expect(201);
    solicitudId = r.body.id;
    expect(r.body).toMatchObject({ estado: 'EVALUADA', origenId: 'EP-LURIGANCHO', fundamento: expect.stringMatching(/Lurigancho/) });
    const total = await Establecimiento.countDocuments();
    expect(r.body.evaluaciones).toHaveLength(total);
    const elegibles = r.body.evaluaciones.filter((e: { elegible: boolean }) => e.elegible);
    expect(elegibles.length).toBeGreaterThan(0);
    expect(elegibles[0]).toMatchObject({ posicion: 1, destinoId: r.body.destinoRecomendadoId });
    expect(Object.keys(elegibles[0].aportes)).toEqual(['cupo', 'hacinamiento', 'distancia', 'fase', 'riesgo']);
    const descartado = r.body.evaluaciones.find((e: { elegible: boolean }) => !e.elegible);
    expect(descartado.motivoDescarte).toBeTruthy();
    expect(await EvaluacionDestino.countDocuments({ solicitud_id: solicitudId })).toBe(total);
    // El fundamento se guarda cifrado
    const crudo = await mongoose.connection.collection('solicitudes_traslado').findOne({ _id: new mongoose.Types.ObjectId(solicitudId) });
    expect(crudo!.fundamento_cifrado).toMatch(/^v1:/);
    expect(JSON.stringify(crudo)).not.toMatch(/Lurigancho supera/);
  });

  it('no admite un segundo trámite abierto para el mismo interno', async () => {
    await request(app).post('/api/traslados').set('Authorization', regionalLima)
      .send({ internoId: internoLima, causal: 'REGRESION_TRATAMIENTO', fundamento: 'Segundo intento mientras el primero sigue abierto' }).expect(409);
  });

  it('rechaza OTROS y toda causal fuera del art. 159 (RF-12)', async () => {
    const r = await request(app).post('/api/traslados').set('Authorization', regionalLima)
      .send({ internoId: internoLima, causal: 'OTROS', fundamento: 'Causal generica que no figura en el articulo 159' }).expect(400);
    expect(r.body.detalles[0].campo).toBe('causal');
  });

  it('no traslada procesados salvo por las causales que el art. 159 permite', async () => {
    const procesado = await Interno.findOne({ establecimiento_id: 'EP-LURIGANCHO', situacion_juridica: 'PROCESADO' }).lean();
    expect(procesado).toBeTruthy();
    const r = await request(app).post('/api/traslados').set('Authorization', regionalLima)
      .send({ internoId: procesado!._id, causal: 'HACINAMIENTO', fundamento: 'Procesado: el hacinamiento no habilita su traslado' }).expect(422);
    expect(r.body.error).toMatch(/procesado/);
    expect(await Auditoria.exists({ accion: 'SOLICITAR_TRASLADO', resultado: 'FALLIDO', entidad_id: procesado!._id })).toBeTruthy();
    await request(app).post('/api/traslados').set('Authorization', regionalLima)
      .send({ internoId: procesado!._id, causal: 'RAZONES_SALUD', fundamento: 'Atencion medica especializada que el establecimiento no ofrece' }).expect(201);
  });

  it('bloquea la autoaprobación en la aplicación y en la base de datos (RF-23, RNF-09)', async () => {
    const otro = await Interno.findOne({ establecimiento_id: 'EP-CALLAO', situacion_juridica: 'SENTENCIADO' }).sort({ _id: -1 }).lean();
    const propia = await request(app).post('/api/traslados').set('Authorization', central)
      .send({ internoId: otro!._id, causal: 'HACINAMIENTO', fundamento: 'Solicitud registrada por el propio administrador central' }).expect(201);
    const r = await request(app).post(`/api/traslados/${propia.body.id}/aprobar`).set('Authorization', central)
      .send({ fundamento: 'Intento de aprobar mi propia solicitud de traslado' }).expect(403);
    expect(r.body.error).toMatch(/segregación/);
    expect(await Auditoria.exists({ accion: 'APROBAR_TRASLADO', resultado: 'DENEGADO', entidad_id: propia.body.id })).toBeTruthy();
    // Aunque alguien salte la aplicación, el validador de la colección lo rechaza
    await expect(DecisionTraslado.collection.insertOne({
      solicitud_id: new mongoose.Types.ObjectId(propia.body.id), solicitante_id: 'USR-0001', decidido_por: 'USR-0001',
      resultado: 'APROBADA', fundamento_cifrado: 'v1:x:y:z', decidida_en: new Date(),
    })).rejects.toMatchObject({ code: 121 });
  });

  it('el administrador central (distinto del solicitante) aprueba con fundamento (RF-20, RF-21)', async () => {
    const det = await request(app).get(`/api/traslados/${solicitudId}`).set('Authorization', central2).expect(200);
    expect(det.body.permisos.puedeDecidir).toBe(true);
    const r = await request(app).post(`/api/traslados/${solicitudId}/aprobar`).set('Authorization', central2)
      .send({ fundamento: 'Se acoge el destino recomendado: cupo libre y régimen admitido.' }).expect(200);
    expect(r.body).toMatchObject({ estado: 'APROBADA', destinoId: det.body.destinoRecomendadoId, decision: { resultado: 'APROBADA', decididoPorId: 'USR-0002' } });
  });

  it('solo el director del establecimiento involucrado registra la ejecución y la ocupación se actualiza (RF-24)', async () => {
    const det = await request(app).get(`/api/traslados/${solicitudId}`).set('Authorization', central).expect(200);
    const destinoId: string = det.body.destinoId;
    const [origenAntes, destinoAntes] = await Promise.all([Establecimiento.findById('EP-LURIGANCHO').lean(), Establecimiento.findById(destinoId).lean()]);

    const ajeno = await iniciarSesion(app, 'director.ep-tacna');
    await request(app).post(`/api/traslados/${solicitudId}/ejecutar`).set('Authorization', ajeno).send({}).expect(404);
    await request(app).post(`/api/traslados/${solicitudId}/ejecutar`).set('Authorization', central).send({}).expect(403);

    const director = await iniciarSesion(app, 'director.ep-lurigancho');
    const r = await request(app).post(`/api/traslados/${solicitudId}/ejecutar`).set('Authorization', director).send({ observacion: 'Traslado realizado' }).expect(200);
    expect(r.body.estado).toBe('EJECUTADA');
    const [origen, destino, interno] = await Promise.all([
      Establecimiento.findById('EP-LURIGANCHO').lean(), Establecimiento.findById(destinoId).lean(), Interno.findById(internoLima).lean(),
    ]);
    expect(origen!.poblacion_actual).toBe(origenAntes!.poblacion_actual - 1);
    expect(destino!.poblacion_actual).toBe(destinoAntes!.poblacion_actual + 1);
    expect(interno!.establecimiento_id).toBe(destinoId);
    await request(app).post(`/api/traslados/${solicitudId}/ejecutar`).set('Authorization', director).send({}).expect(422);
  });

  it('el auditor reconstruye quién solicitó, decidió y ejecutó y con qué valores', async () => {
    const r = await request(app).get(`/api/auditoria?entidad=solicitudes_traslado&entidadId=${solicitudId}`).set('Authorization', auditor).expect(200);
    const acciones = r.body.datos.map((d: { accion: string }) => d.accion);
    expect(acciones).toEqual(expect.arrayContaining(['SOLICITAR_TRASLADO', 'APROBAR_TRASLADO', 'EJECUTAR_TRASLADO']));
    const ejec = r.body.datos.find((d: { accion: string }) => d.accion === 'EJECUTAR_TRASLADO');
    expect(ejec.valorAnterior.interno_en).toBe('EP-LURIGANCHO');
    expect(ejec.usuario).toBeTruthy();
  });

  it('el auditor consulta el traslado pero no lee el texto libre del fundamento', async () => {
    const url = '/api/traslados/' + solicitudId;
    const r = await request(app).get(url).set('Authorization', auditor).expect(200);
    const texto = JSON.stringify(r.body);
    expect(texto).not.toMatch(/Lurigancho supera/);
    expect(texto).not.toMatch(/Se acoge el destino/);
    expect(r.body.fundamento).toMatch(/^Reservado/);
    expect(r.body.decision.fundamento).toMatch(/^Reservado/);
    const propio = await request(app).get(url).set('Authorization', central2).expect(200);
    expect(propio.body.fundamento).toMatch(/Lurigancho supera/);
  });

  it('la observacion de la ejecucion se guarda cifrada y no queda en claro en la auditoria', async () => {
    const crudo = await mongoose.connection.collection('solicitudes_traslado').findOne({ _id: new mongoose.Types.ObjectId(solicitudId) });
    expect(crudo!.observacion_cifrada).toMatch(/^v1:/);
    expect(JSON.stringify(crudo)).not.toMatch(/Traslado realizado/);
    const reg = await Auditoria.findOne({ accion: 'EJECUTAR_TRASLADO', entidad_id: solicitudId }).lean();
    expect(JSON.stringify(reg)).not.toMatch(/Traslado realizado/);
    const r = await request(app).get('/api/traslados/' + solicitudId).set('Authorization', central2).expect(200);
    expect(r.body.observacion).toBe('Traslado realizado');
    const a = await request(app).get('/api/traslados/' + solicitudId).set('Authorization', auditor).expect(200);
    expect(a.body.observacion).toMatch(/^Reservado/);
  });

  it('rechaza con motivo obligatorio (RF-22)', async () => {
    const otro = await Interno.findOne({ establecimiento_id: 'EP-HUARAL', situacion_juridica: 'SENTENCIADO' }).lean();
    const s = await request(app).post('/api/traslados').set('Authorization', regionalLima)
      .send({ internoId: otro!._id, causal: 'ACERCAMIENTO_FAMILIAR', fundamento: 'Solicitud de acercamiento a la familia del interno' }).expect(201);
    await request(app).post(`/api/traslados/${s.body.id}/rechazar`).set('Authorization', central).send({ fundamento: 'corto' }).expect(400);
    const r = await request(app).post(`/api/traslados/${s.body.id}/rechazar`).set('Authorization', central)
      .send({ fundamento: 'No se acredita el vínculo familiar en la región de destino.' }).expect(200);
    expect(r.body).toMatchObject({ estado: 'RECHAZADA', decision: { resultado: 'RECHAZADA' } });
  });
});
