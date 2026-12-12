// Pruebas del esquema de la base (base/01_esquema.sql) en un PostgreSQL embebido.
// Valores de ejemplo, no son mediciones reales.
// Uso: npm install  →  node --test pruebas/base.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const db = new PGlite({ extensions: { pgcrypto } });
// Roles que existen en Supabase.
await db.exec("create role anon nologin; create role authenticated nologin;");
for (const f of ["01_esquema.sql", "02_capas.sql", "03_fotos.sql", "04_lluvia.sql", "05_pronostico.sql", "06_modelo.sql", "07_contingencias.sql", "08_foto_novedad.sql", "09_avisos.sql", "10_cargada_tarde.sql", "11_alertas_aemsa.sql"]) await db.exec(fs.readFileSync(path.join(RAIZ, "base", f), "utf8"));
await db.exec(`
  insert into bocas (br, lon, lat, progresiva_m, profundidad_m, nivel_critico_m, plan, monitoreada) values
    (1, -68.70, -32.90, 0, 5.00, 0.70, 'A', true),
    (2, -68.69, -32.90, 100, 4.00, 0.60, 'B', true),
    (3, -68.68, -32.90, 200, null, null, null, false);`);

let n = 0;
const uuid = () => "00000000-0000-4000-8000-" + String(++n).padStart(12, "0");
const uno = async (sql, params = []) => Object.values((await db.query(sql, params)).rows[0])[0];
const comoAnon = async (sql, params = []) => {
  await db.exec("set role anon");
  try { return await uno(sql, params); } finally { await db.exec("reset role"); }
};
const falla = async (promesa, texto) => {
  await assert.rejects(promesa, (e) => { assert.match(e.message, texto); return true; });
};

const CARGA = await uno("select crear_clave('carga', 'Cuadrilla de prueba')");
const VISOR = await uno("select crear_clave('visor', 'Visor de prueba')");
const ADMIN = await uno("select crear_clave('admin', 'Admin de prueba')");
const ronda = (items, t = "now()") => comoAnon(
  `select app_cargar_ronda($1, 'Técnico Uno', ${t}, $2::jsonb)`, [CARGA, JSON.stringify(items)]);

test("las claves se generan legibles y sólo se guarda el hash", async () => {
  assert.match(CARGA, /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
  assert.equal(await uno("select count(*)::int from claves where hash like '%' || replace($1, '-', '') || '%'", [CARGA]), 0);
  assert.deepEqual(await comoAnon("select app_entrar($1)", [CARGA.toLowerCase().replace(/-/g, " ")]), { tipo: "carga", etiqueta: "Cuadrilla de prueba" });
  await falla(comoAnon("select app_entrar('AAAA-BBBB-CCCC')"), /Clave incorrecta/);
});

test("desde internet no se leen ni se escriben las tablas", async () => {
  for (const t of ["bocas", "claves", "mediciones", "novedades", "eventos", "planilla", "capas", "fotos", "lluvia", "pronostico", "lluvia_dcc", "pronostico_oficial"]) {
    await falla(comoAnon(`select count(*) from ${t}`), /permission denied/);
  }
  await falla(comoAnon("insert into mediciones (cliente_id, br, medido_en, distancia_m, cargado_por) values (gen_random_uuid(), 1, now(), 1, 'x')"), /permission denied/);
  await falla(comoAnon("select crear_clave('admin', 'intruso')"), /permission denied/);
  await falla(comoAnon("select cerrar_evento()"), /permission denied/);
  assert.ok(await comoAnon("select app_latido()"));
});

test("una ronda se guarda, abre el evento y un reintento no duplica", async () => {
  const items = [{ cliente_id: uuid(), br: 1, d: 0.85 }, { cliente_id: uuid(), br: 2, d: "0.62", des: true, obs: "agua en la calzada" }];
  const r1 = await ronda(items);
  assert.equal(r1.guardadas, 2);
  const r2 = await ronda(items);
  assert.deepEqual([r2.guardadas, r2.repetidas], [0, 2]);
  assert.equal(await uno("select count(*)::int from eventos where fin is null"), 1);
  assert.equal(await uno("select count(distinct ronda)::int from mediciones"), 1);
});

test("la carga rechaza lo que no tiene sentido", async () => {
  await falla(ronda([{ cliente_id: uuid(), br: 1, d: 85 }]), /más que la profundidad.*centímetros/);
  await falla(ronda([{ cliente_id: uuid(), br: 1, d: -0.1 }]), /negativa/);
  await falla(ronda([{ cliente_id: uuid(), br: 3, d: 1 }]), /no está entre las bocas/);
  await falla(ronda([{ cliente_id: uuid(), br: 1, d: 1 }], "now() + interval '1 hour'"), /futuro/);
  await falla(ronda([]), /No hay mediciones/);
  await falla(comoAnon("select app_cargar_ronda($1, 'X', now(), '[]'::jsonb)", [CARGA]), /nombre/);
  await falla(comoAnon("select app_cargar_ronda($1, 'Visor', now(), $2::jsonb)", [VISOR, JSON.stringify([{ cliente_id: uuid(), br: 1, d: 1 }])]), /Clave incorrecta/);
});

test("app_datos devuelve lo que necesita la app, con los nombres de src/logica.js", async () => {
  const d = await comoAnon("select app_datos($1)", [VISOR]);
  assert.equal(d.acceso, "visor");
  assert.equal(d.bocas.length, 3);
  assert.deepEqual(Object.keys(d.bocas[0]).sort(), ["br", "cota", "crit", "lat", "lon", "mon", "mslink", "plan", "prof", "prog", "progFuente", "ubic"].sort());
  const m = d.mediciones.find((x) => x.br === 2);
  assert.deepEqual([Number(m.d), m.des, m.obs, m.por, m.anulada], [0.62, true, "agua en la calzada", "Técnico Uno", false]);
  assert.equal(typeof m.t, "number");
  assert.ok(Math.abs(m.t - d.servidor) < 60000);
  assert.equal(d.evento.fin, null);
});

test("novedades: se guardan, se validan y no se duplican", async () => {
  const nov = { cliente_id: uuid(), tipo: "b_pedido", t: new Date().toISOString(), br: 2, caudal: 197, rpm: 1100, txt: "Se pide el Plan B" };
  const q = "select app_cargar_novedad($1, 'Técnico Uno', $2::jsonb)";
  assert.equal((await comoAnon(q, [CARGA, JSON.stringify(nov)])).guardada, true);
  assert.equal((await comoAnon(q, [CARGA, JSON.stringify(nov)])).guardada, false);
  await falla(comoAnon(q, [CARGA, JSON.stringify({ ...nov, cliente_id: uuid(), tipo: "inventado" })]), /check/);
  const d = await comoAnon("select app_datos($1)", [CARGA]);
  assert.deepEqual([d.novedades[0].tipo, Number(d.novedades[0].caudal), d.novedades[0].rpm], ["b_pedido", 197, 1100]);
});

test("nada se borra ni se reescribe; anular deja el rastro", async () => {
  const id = await uno("select id from mediciones where br = 1 order by id limit 1");
  await falla(db.query("delete from mediciones where id = $1", [id]), /No se borran/);
  await falla(db.query("update mediciones set distancia_m = 3 where id = $1", [id]), /no se modifica/);
  // Otra persona con la misma clave no puede anular lo ajeno.
  await falla(comoAnon("select app_anular($1, 'Técnico Dos', 'medicion', $2, 'error de tipeo')", [CARGA, id]), /No se pudo anular/);
  await falla(comoAnon("select app_anular($1, 'Técnico Uno', 'medicion', $2, 'x')", [CARGA, id]), /motivo/);
  assert.deepEqual(await comoAnon("select app_anular($1, 'Técnico Uno', 'medicion', $2, 'error de tipeo')", [CARGA, id]), { anulada: true });
  await falla(comoAnon("select app_anular($1, 'DIRCAS', 'medicion', $2, 'otra vez')", [ADMIN, id]), /ya estaba anulada/);
  await falla(db.query("update mediciones set anulada = false where id = $1", [id]), /no se modifica/);
  const fila = (await db.query("select anulada, anulada_por, anulada_motivo from mediciones where id = $1", [id])).rows[0];
  assert.deepEqual(fila, { anulada: true, anulada_por: "Técnico Uno", anulada_motivo: "error de tipeo" });
  assert.equal(await uno("select count(*)::int from planilla where id = $1", [id]), 0);
});

test("una clave dada de baja deja de servir en el acto", async () => {
  const id = await uno("select id from claves where tipo = 'visor'");
  await db.query("select baja_clave($1::smallint)", [id]);
  await falla(comoAnon("select app_datos($1)", [VISOR]), /Clave incorrecta/);
});

test("la planilla calcula el Δ como la de DIRCAS", async () => {
  const r = (await db.query("select boca, nivel_medido_m::float as m, nivel_critico_m::float as c, delta_m::float as delta, observaciones from planilla where boca = 'BR 2'")).rows[0];
  assert.deepEqual(r, { boca: "BR 2", m: 0.62, c: 0.6, delta: 0.02, observaciones: "Desbordando · agua en la calzada" });
});

test("capas del mapa: con clave, y sin volver a mandarlas si no cambiaron", async () => {
  await db.exec(`insert into capas (nombre, datos) values ('calles', '[{"k":3,"n":"Calle","c":[[0,0],[1,1]]}]'), ('planes', '{"A":{}}')`);
  const c = await comoAnon("select app_capas($1)", [CARGA]);
  assert.equal(c.calles[0].n, "Calle");
  assert.deepEqual(await comoAnon("select app_capas($1, $2::bigint)", [CARGA, c.version]), { version: c.version });
  await falla(comoAnon("select app_capas('AAAA-BBBB-CCCC')"), /Clave incorrecta/);
});

test("fotos: van atadas a una medición, sólo JPEG, y se ven con cualquier clave", async () => {
  const med = uuid();
  await comoAnon("select app_cargar_ronda($1, 'Técnico Uno', now(), $2::jsonb, $3::jsonb)",
    [CARGA, JSON.stringify([{ cliente_id: med, br: 1, d: 1.5 }]), JSON.stringify({ lat: -32.9001, lon: -68.7002, precision: 9 })]);
  const jpeg = Buffer.alloc(2000, 7); jpeg[0] = 0xff; jpeg[1] = 0xd8; jpeg[2] = 0xff;
  const foto = { cliente_id: uuid(), de: med, t: new Date().toISOString(), datos: jpeg.toString("base64"), ancho: 1024, alto: 768, gps: { lat: -32.9001, lon: -68.7002, precision: 9 } };
  const q = "select app_cargar_foto($1, 'Técnico Uno', $2::jsonb)";
  assert.equal((await comoAnon(q, [CARGA, JSON.stringify(foto)])).guardada, true);
  assert.equal((await comoAnon(q, [CARGA, JSON.stringify(foto)])).guardada, false);
  await falla(comoAnon(q, [CARGA, JSON.stringify({ ...foto, cliente_id: uuid(), de: uuid() })]), /no está en la base/);
  const png = Buffer.alloc(2000, 7); png.write("\x89PNG", 0, "latin1");
  await falla(comoAnon(q, [CARGA, JSON.stringify({ ...foto, cliente_id: uuid(), datos: png.toString("base64") })]), /JPEG/);
  await falla(comoAnon(q, [CARGA, JSON.stringify({ ...foto, cliente_id: uuid(), datos: "no es base64 !!" })]), /dañada|vacía/);
  await falla(comoAnon(q, ["AAAA-BBBB-CCCC", JSON.stringify({ ...foto, cliente_id: uuid() })]), /Clave incorrecta/);

  const VISOR2 = await uno("select crear_clave('visor', 'Otro visor')");
  const l = await comoAnon("select app_fotos($1)", [VISOR2]);
  const mid = await uno("select id from mediciones where cliente_id = $1", [med]);
  assert.deepEqual(l.fotos.map((f) => [f.med, f.br, f.por]), [[mid, 1, "Técnico Uno"]]);
  // GPS: el celular estaba a unos 22 m de la BR 1 (boca en -68.70, -32.90).
  const g = l.gps.find((x) => x.med === mid);
  assert.ok(g.a > 15 && g.a < 30, "distancia " + g.a);
  assert.equal(g.prec, 9);
  const f = await comoAnon("select app_foto($1, $2)", [VISOR2, l.fotos[0].id]);
  assert.equal(f.datos, jpeg.toString("base64"));
  await falla(db.query("delete from fotos"), /No se borran/);
  const p = (await db.query("select gps_a_m_de_la_boca as a, fotos::int as n from planilla where id = $1", [mid])).rows[0];
  assert.deepEqual([p.a, p.n], [g.a, 1]);
});

test("lluvia: sólo con clave de sensor, ignora repetidas y lecturas raras, y la app la lee", async () => {
  const SENSOR = await uno("select crear_clave('sensor', 'Recolector de prueba')");
  // La clave de sensor no entra a la app.
  await falla(comoAnon("select app_entrar($1)", [SENSOR]), /Clave incorrecta/);
  const mza = (min) => { // hora de Mendoza (UTC-3) en el formato de AEMSA, hace «min» minutos
    const d = new Date(Date.now() - min * 60000 - 3 * 3600000);
    const p = (n) => String(n).padStart(2, "0");
    return p(d.getUTCDate()) + "/" + p(d.getUTCMonth() + 1) + "/" + d.getUTCFullYear() + " " + p(d.getUTCHours()) + ":" + p(d.getUTCMinutes());
  };
  const lecturas = [
    { "Estación": "Russell", "Leído": mza(30), "Acumulado Dia": 1.5, "Intensidad Lluvia (mm/h)": 0, "Coordenadas": [-33.0, -68.75] },
    { "Estación": "Russell", "Leído": mza(20), "Acumulado Dia": "4,25", "Intensidad Lluvia (mm/h)": 18, "Coordenadas": [-33.0, -68.75] },
    { "Estación": "Las Violetas", "Leído": mza(20), "Acumulado Dia": "", "Intensidad Lluvia (mm/h)": 0, "Coordenadas": [-32.8, -68.6] },
    { "Estación": "Sin hora", "Leído": "ayer", "Acumulado Dia": 3 },
    { "Estación": "Futuro", "Leído": mza(-120), "Acumulado Dia": 3 },
  ];
  const q = "select app_cargar_lluvia($1, $2::jsonb)";
  assert.deepEqual(await comoAnon(q, [SENSOR, JSON.stringify(lecturas)]), { guardadas: 3 });
  assert.deepEqual(await comoAnon(q, [SENSOR, JSON.stringify(lecturas)]), { guardadas: 0 });
  await falla(comoAnon(q, [CARGA, JSON.stringify(lecturas)]), /Clave incorrecta/);
  // La hora de Mendoza se guarda bien (UTC-3).
  const t = await uno("select extract(epoch from leido_en)::bigint * 1000 from lluvia where estacion = 'Russell' order by leido_en desc limit 1");
  assert.ok(Math.abs(t - (Date.now() - 20 * 60000)) < 61000, "hora corrida: " + new Date(t).toISOString());
  const l = await comoAnon("select app_lluvia($1)", [CARGA]);
  assert.equal(l.fuente, "AEMSA");
  assert.deepEqual(l.estaciones.map((e) => e.nombre), ["Las Violetas", "Russell"]);
  const r = l.lecturas.filter((x) => x.est === "Russell");
  assert.deepEqual(r.map((x) => [Number(x.dia), Number(x.int)]), [[1.5, 0], [4.25, 18]]);
  assert.equal(l.lecturas.find((x) => x.est === "Las Violetas").dia, null);
  await falla(comoAnon("select app_lluvia($1)", [SENSOR]), /Clave incorrecta/);
});

test("pronóstico: lo carga la clave de sensor, no se repite en el mismo minuto, y la app lee la última corrida", async () => {
  const SENSOR = await uno("select crear_clave('sensor', 'Recolector de pronóstico')");
  const ini = Math.floor(Date.now() / 3600000) * 3600;
  const puntos = [
    { punto: "Guaymallén", lat: -32.89, lon: -68.74, inicio: ini, mm: [0, 1.25, 7, null, -2], prob: [5, 40, 90, null, 10] },
    { punto: "Ciudad y Las Heras", lat: -32.89, lon: -68.845, inicio: ini, mm: [0, 0.4], prob: null },
  ];
  const q = "select app_cargar_pronostico($1, $2::jsonb)";
  assert.equal((await comoAnon(q, [SENSOR, JSON.stringify(puntos)])).guardados, 2);
  assert.equal((await comoAnon(q, [SENSOR, JSON.stringify(puntos)])).guardados, 0);
  await falla(comoAnon(q, [CARGA, JSON.stringify(puntos)]), /Clave incorrecta/);
  await falla(comoAnon(q, [SENSOR, JSON.stringify([{ ...puntos[0], inicio: ini - 3 * 86400 }])]), /hora de inicio/);
  await falla(comoAnon(q, [SENSOR, JSON.stringify([{ ...puntos[0], mm: [] }])]), /1 a 96 horas/);
  const p = await comoAnon("select app_pronostico($1)", [CARGA]);
  assert.equal(p.fuente, "Open-Meteo");
  assert.deepEqual(p.puntos.map((x) => x.punto), ["Ciudad y Las Heras", "Guaymallén"]);
  const g = p.puntos[1];
  assert.equal(g.t0, ini * 1000);
  assert.deepEqual(g.mm.map(Number), [0, 1.3, 7, 0, 0]);   // redondeo a 0,1 mm; vacío y negativo → 0
  assert.deepEqual(g.prob, [5, 40, 90, null, 10]);
  assert.equal(p.puntos[0].prob, null);
  await falla(comoAnon("select app_pronostico($1)", [SENSOR]), /Clave incorrecta/);
  // Para repasar: sin corridas antes de esa hora no hay pronóstico.
  assert.equal(await comoAnon("select app_pronostico($1, $2::timestamptz)", [CARGA, "2020-01-01T00:00:00Z"]), null);
});

test("modelo lluvia → bocas: el recolector pisa los miembros y la app baja la tabla y los miembros sólo cuando cambian", async () => {
  const SENSOR = await uno("select crear_clave('sensor', 'Recolector de conjuntos')");
  assert.equal(await comoAnon("select app_modelo($1)", [CARGA]), null);          // sin tabla cargada
  await db.query("insert into modelo_respuesta (version, nota, tabla) values ('v1', 'prueba', $1::jsonb)", [JSON.stringify({ horas: [14], resp: {} })]);
  const ini = Math.floor(Date.now() / 3600000) * 3600;
  const pts = [{ punto: "Guaymallén", inicio: ini, modelos: { ecmwf_ifs025: [[0, 1.5], [0, 0]], gem_global: [[2, 0]] } }];
  const q = "select app_cargar_miembros($1, $2::jsonb)";
  assert.equal((await comoAnon(q, [SENSOR, JSON.stringify(pts)])).guardados, 1);
  assert.equal((await comoAnon(q, [SENSOR, JSON.stringify(pts)])).guardados, 1);     // se pisa, no se acumula
  assert.equal(Number(await uno("select count(*) from pronostico_miembros")), 1);
  await falla(comoAnon(q, [CARGA, JSON.stringify(pts)]), /Clave incorrecta/);
  await falla(comoAnon(q, [SENSOR, JSON.stringify([{ ...pts[0], modelos: { x: Array(61).fill([0]) } }])]), /hasta 60 miembros/);
  await falla(comoAnon(q, [SENSOR, JSON.stringify([{ ...pts[0], inicio: ini - 3 * 86400 }])]), /hora de inicio/);
  await falla(comoAnon("select * from pronostico_miembros"), /permission denied/);
  await falla(comoAnon("select * from modelo_respuesta"), /permission denied/);
  const m = await comoAnon("select app_modelo($1)", [ADMIN]);
  assert.equal(m.version, "v1");
  assert.deepEqual(m.tabla.horas, [14]);
  assert.equal(m.miembros[0].t0, ini * 1000);
  assert.deepEqual(m.miembros[0].modelos.gem_global, [[2, 0]]);
  // Con la versión y la corrida que ya tiene el celular, no repite lo pesado.
  const m2 = await comoAnon("select app_modelo($1, $2, $3)", [CARGA, "v1", new Date(m.corrida).toISOString()]);
  assert.equal(m2.tabla, null);
  assert.equal(m2.miembros, null);
  await falla(comoAnon("select app_modelo($1)", [SENSOR]), /Clave incorrecta/);
});

test("Contingencias: la clave de sensor carga lluvia y pronóstico oficial sin repetir, y la app lee la última versión", async () => {
  const SENSOR = await uno("select crear_clave('sensor', 'Recolector de Contingencias')");
  const mza = (ms) => new Date(ms - 3 * 3600000).toISOString().slice(0, 19).replace("T", " ");   // hora de Mendoza
  const ahora = Date.now();
  const l = [
    { id: 16, nombre: "Las Violetas", t: mza(ahora - 120000), mm: "0", lat: -32.83, lon: -68.6 },
    { id: 16, nombre: "Las Violetas", t: mza(ahora - 60000), mm: "1,2", lat: -32.83, lon: -68.6 },
    { id: 12, nombre: "Perdriel", t: mza(ahora - 4 * 86400000), mm: "3" },          // muy vieja: se saltea
    { id: "x", nombre: "Mala", t: mza(ahora), mm: "1" },                            // id raro: se saltea
  ];
  const q = "select app_cargar_lluvia_dcc($1, $2::jsonb)";
  assert.equal((await comoAnon(q, [SENSOR, JSON.stringify(l)])).guardadas, 2);
  assert.equal((await comoAnon(q, [SENSOR, JSON.stringify(l)])).guardadas, 0);
  await falla(comoAnon(q, [CARGA, JSON.stringify(l)]), /Clave incorrecta/);
  assert.deepEqual((await db.query("select precipitacion_mm::float from lluvia_dcc order by leido_en")).rows.map((r) => r.precipitacion_mm), [0, 1.2]);
  // La hora se toma como de Mendoza.
  assert.ok(Math.abs(Number(await uno("select extract(epoch from max(leido_en)) * 1000 from lluvia_dcc")) - (ahora - 60000)) < 1000);

  const hoy = new Date(ahora - 3 * 3600000).toISOString().slice(0, 10);
  const man = new Date(ahora - 3 * 3600000 + 86400000).toISOString().slice(0, 10);
  const d = [
    { id: 1, fecha: hoy, pronostico: "Tormentas por la tarde.", maxima: 26, minima: -2.5, alerta: 0, imagenNombre: "Inestable" },
    { id: 2, fecha: man, pronostico: "Despejado.", maxima: "30", minima: "15", alerta: 1, imagenNombre: "Despejado" },
  ];
  const qp = "select app_cargar_pronostico_oficial($1, $2::jsonb)";
  assert.equal((await comoAnon(qp, [SENSOR, JSON.stringify(d)])).guardados, 2);
  assert.equal((await comoAnon(qp, [SENSOR, JSON.stringify(d)])).guardados, 0);
  // El meteorólogo cambia el texto de hoy: se guarda la versión nueva y la app muestra ésa.
  assert.equal((await comoAnon(qp, [SENSOR, JSON.stringify([{ ...d[0], pronostico: "Tormentas fuertes por la tarde." }])])).guardados, 1);
  await falla(comoAnon(qp, [CARGA, JSON.stringify(d)]), /Clave incorrecta/);
  const p = await comoAnon("select app_pronostico_oficial($1)", [ADMIN]);
  assert.match(p.fuente, /Contingencias/);
  assert.deepEqual(p.dias.map((x) => [x.fecha, x.texto, Number(x.min), x.alerta, x.cielo]),
    [[hoy, "Tormentas fuertes por la tarde.", -2.5, 0, "Inestable"], [man, "Despejado.", 15, 1, "Despejado"]]);
  await falla(comoAnon("select app_pronostico_oficial($1)", [SENSOR]), /Clave incorrecta/);
});

test("motobomba encendida: con clave de carga sólo entra con la foto del clorinador, y las dos van juntas", async () => {
  const jpeg = Buffer.alloc(3000, 5); jpeg[0] = 0xff; jpeg[1] = 0xd8; jpeg[2] = 0xff;
  const ahora = new Date().toISOString();
  const nov = { cliente_id: uuid(), tipo: "b_encendido", t: ahora, caudal: 180 };
  const foto = { cliente_id: uuid(), t: ahora, datos: jpeg.toString("base64"), ancho: 800, alto: 600 };
  // Sin foto: la clave de carga no puede; la de admin sí (DIRCAS cargando algo atrasado).
  await falla(comoAnon("select app_cargar_novedad($1, 'Técnico Uno', $2::jsonb)", [CARGA, JSON.stringify(nov)]), /foto del clorinador/);
  const otra = { ...nov, cliente_id: uuid() };
  assert.equal((await comoAnon("select app_cargar_novedad($1, 'DIRCAS', $2::jsonb)", [ADMIN, JSON.stringify(otra)])).guardada, true);
  // Otras novedades siguen sin foto.
  assert.equal((await comoAnon("select app_cargar_novedad($1, 'Técnico Uno', $2::jsonb)", [CARGA, JSON.stringify({ cliente_id: uuid(), tipo: "aviso", t: ahora, txt: "Prueba" })])).guardada, true);

  const q = "select app_cargar_novedad_foto($1, 'Técnico Uno', $2::jsonb, $3::jsonb)";
  // Foto mala: no entra ni la foto ni la novedad.
  const png = Buffer.alloc(2000, 7); png.write("\x89PNG", 0, "latin1");
  await falla(comoAnon(q, [CARGA, JSON.stringify(nov), JSON.stringify({ ...foto, datos: png.toString("base64") })]), /JPEG/);
  assert.equal(Number(await uno("select count(*) from novedades where cliente_id = $1", [nov.cliente_id])), 0);
  // Bien: entran las dos; un reintento no duplica.
  const r = await comoAnon(q, [CARGA, JSON.stringify(nov), JSON.stringify(foto)]);
  assert.deepEqual([r.guardada, r.foto], [true, true]);
  const r2 = await comoAnon(q, [CARGA, JSON.stringify(nov), JSON.stringify(foto)]);
  assert.deepEqual([r2.guardada, r2.foto], [false, false]);
  // Después de la llamada, la exigencia sigue en pie.
  await falla(comoAnon("select app_cargar_novedad($1, 'Técnico Uno', $2::jsonb)", [CARGA, JSON.stringify({ ...nov, cliente_id: uuid() })]), /foto del clorinador/);

  const nid = await uno("select id from novedades where cliente_id = $1", [nov.cliente_id]);
  const l = await comoAnon("select app_fotos($1)", [ADMIN]);
  assert.equal(l.novedad_foto, true);
  const f = l.fotos.find((x) => x.nov === nid);
  assert.ok(f && f.med === null && f.br === null);
  const v = await comoAnon("select app_foto($1, $2)", [CARGA, f.id]);
  assert.deepEqual([v.nov, v.datos], [nid, jpeg.toString("base64")]);
  await falla(db.query("insert into fotos (cliente_id, tomada_en, datos, cargado_por) values (gen_random_uuid(), now(), $1, 'Prueba')", [jpeg]), /fotos_de_una_cosa/);
  // Se puede volver a correr.
  await db.exec(fs.readFileSync(path.join(RAIZ, "base", "08_foto_novedad.sql"), "utf8"));
});

test("comparar lluvia: AEMSA contra la DCC, con las dos formas de sumar la DCC y nombres con o sin acento", async () => {
  await db.exec(`
    insert into lluvia (estacion, leido_en, acumulado_dia_mm, intensidad_mm_h) values
      ('Russell', '2026-12-05 10:00-03', 0, 0), ('Russell', '2026-12-05 11:00-03', 3.2, 6), ('Russell', '2026-12-05 12:00-03', 5, 1),
      ('Los Alamos', '2026-12-05 12:00-03', 1.4, 0);
    insert into lluvia_dcc (estacion_id, estacion, leido_en, precipitacion_mm) values
      (14, 'Russell', '2026-12-05 10:30-03', 1), (14, 'Russell', '2026-12-05 10:45-03', 2),
      (14, 'Russell', '2026-12-05 11:10-03', 1.5), (14, 'Russell', '2026-12-05 11:40-03', 3), (14, 'Russell', '2026-12-05 12:30-03', 0),
      (32, 'Los Álamos', '2026-12-05 11:00-03', 1.2),
      (16, 'Las Violetas', '2026-12-04 23:59-03', 9);`);
  const filas = (await db.query(fs.readFileSync(path.join(RAIZ, "herramientas", "comparar_lluvia.sql"), "utf8"))).rows;
  const r = filas.find((x) => x.estacion === "Russell");
  assert.deepEqual([+r.aemsa_dia_mm, +r.dcc_suma_registros_mm, +r.dcc_suma_max_hora_mm, r.registros_con_lluvia, r.primera_lluvia, r.ultima_lluvia],
    [5, 7.5, 5, 4, "10:30", "11:40"]);
  const a = filas.find((x) => x.estacion === "Los Álamos");
  assert.deepEqual([+a.aemsa_dia_mm, +a.dcc_suma_registros_mm], [1.4, 1.2]);
  // Fuera del período (el 04/12) no aparece. No se cuenta el total de filas: otras pruebas guardan lluvia con la
  // hora actual y, si se corre el 05 o 06/12/2026, caen dentro del período.
  assert.ok(filas.every((x) => ["2026-12-05", "2026-12-06"].includes(new Date(x.dia).toISOString().slice(0, 10))));
  assert.ok(!filas.some((x) => x.estacion === "Las Violetas" && +x.dcc_suma_registros_mm === 9));
});
