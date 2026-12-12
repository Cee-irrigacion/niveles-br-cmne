// Pruebas de los avisos al celular (base/09_avisos.sql) en un PostgreSQL embebido. Valores de ejemplo.
// Uso: node --test pruebas/avisos.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const db = new PGlite({ extensions: { pgcrypto } });
await db.exec("create role anon nologin; create role authenticated nologin;");
for (const f of ["01_esquema", "02_capas", "03_fotos", "04_lluvia", "05_pronostico", "06_modelo", "07_contingencias", "08_foto_novedad", "09_avisos", "10_cargada_tarde", "11_alertas_aemsa"])
  await db.exec(fs.readFileSync(path.join(RAIZ, "base", f + ".sql"), "utf8"));
// Se puede correr de nuevo sin romper nada.
await db.exec(fs.readFileSync(path.join(RAIZ, "base", "09_avisos.sql"), "utf8"));
await db.exec(`
  insert into bocas (br, lon, lat, progresiva_m, profundidad_m, nivel_critico_m, plan, monitoreada) values
    (1, -68.70, -32.90, 0, 5.00, 0.70, 'A', true),
    (2, -68.69, -32.90, 100, 4.00, 0.60, 'B', true);`);

let n = 0;
const uuid = () => "00000000-0000-4000-8000-" + String(++n).padStart(12, "0");
const uno = async (sql, params = []) => Object.values((await db.query(sql, params)).rows[0])[0];
const comoAnon = async (sql, params = []) => {
  await db.exec("set role anon");
  try { return await uno(sql, params); } finally { await db.exec("reset role"); }
};
const CARGA = await uno("select crear_clave('carga', 'Cuadrilla de prueba')");
const VISOR = await uno("select crear_clave('visor', 'Autoridades de prueba')");
const ADMIN = await uno("select crear_clave('admin', 'DIRCAS de prueba')");
// Ronda: {br: distancia} hace «min» minutos.
const ronda = (med, min = 0, des = {}) => comoAnon(`select app_cargar_ronda($1, 'Técnico Uno', now() - make_interval(mins => ${min}), $2::jsonb)`,
  [CARGA, JSON.stringify(Object.entries(med).map(([br, d]) => ({ cliente_id: uuid(), br: +br, d, des: !!des[br] })))]);
const novedad = (tipo, extra = {}) => comoAnon("select app_cargar_novedad($1, 'Técnico Uno', $2::jsonb)",
  [CARGA, JSON.stringify({ cliente_id: uuid(), tipo, t: new Date().toISOString(), ...extra })]);
const ultimo = async () => (await db.query("select * from avisos order by id desc limit 1")).rows[0];
const cuantos = () => uno("select count(*)::int from avisos");
const sub = (clave, i) => comoAnon("select app_avisos_suscribir($1, $2::jsonb)",
  [clave, JSON.stringify({ endpoint: "https://push.ejemplo.com/s/" + i + "-abcdefghijklmnop", keys: { p256dh: "B".repeat(87), auth: "a".repeat(22) } })]);

test("desde internet no se ven los avisos ni los celulares, y sólo la función de Supabase toma la cola", async () => {
  for (const t of ["avisos", "avisos_suscripciones", "avisos_ajustes"]) {
    await assert.rejects(comoAnon(`select count(*) from ${t}`), /permission denied/);
  }
  await assert.rejects(comoAnon("select avisos_tomar()"), /permission denied/);
  await assert.rejects(comoAnon("select _avisos_evaluar(1)"), /permission denied/);
  await assert.rejects(comoAnon("select app_avisos_suscribir('AAAA-BBBB-CCCC', '{}'::jsonb)"), /Clave incorrecta/);
});

test("celulares anotados: uno por clave de cada tipo; el mismo celular no se duplica", async () => {
  await sub(CARGA, 1); await sub(VISOR, 2); await sub(ADMIN, 3);
  const r = await sub(VISOR, 2);
  assert.equal(r.tipo, "visor");
  assert.equal(await uno("select count(*)::int from avisos_suscripciones"), 3);
});

test("niveles: inicio sólo a DIRCAS, alerta, crítico, baja sin aviso, vuelve a crítico, normalidad", async () => {
  await ronda({ 1: 1.5, 2: 1.4 });
  let a = await ultimo();
  assert.equal(a.nivel, "inicio"); assert.deepEqual(a.para, ["admin"]); assert.match(a.texto, /Todo normal: BR 1 a 80 cm · BR 2 a 80 cm/);

  await ronda({ 1: 1.5, 2: 1.4 });             // igual: nada nuevo
  assert.equal((await ultimo()).id, a.id);

  await ronda({ 1: 0.95, 2: 1.4 });            // BR 1 a 25 cm
  a = await ultimo();
  assert.equal(a.nivel, "atencion"); assert.equal(a.enviar, true); assert.equal(a.urgente, false);
  assert.deepEqual(a.para, ["admin", "visor", "carga"]);
  assert.match(a.texto, /^BR 1 a 25 cm del crítico\. Ronda de las \d\d:\d\d\.$/);

  await ronda({ 1: 0.92, 2: 1.4 });            // sigue en alerta: no se repite
  assert.equal((await ultimo()).id, a.id);

  await ronda({ 1: 0.65, 2: 1.4 });            // BR 1 pasó el crítico
  a = await ultimo();
  assert.equal(a.nivel, "critico"); assert.equal(a.urgente, true); assert.equal(a.enviar, true);
  assert.match(a.texto, /BR 1 pasó el crítico por 5 cm\. Activar el Plan A\./);

  await ronda({ 1: 0.85, 2: 1.4 });            // baja a alerta: se registra sin avisar
  a = await ultimo();
  assert.equal(a.nivel, "atencion"); assert.equal(a.enviar, false);

  await ronda({ 1: 0.80, 2: 0.60 });           // BR 2 en el crítico: vuelve a crítico y se avisa
  a = await ultimo();
  assert.equal(a.nivel, "critico"); assert.equal(a.enviar, true); assert.match(a.texto, /BR 2 en el crítico\. Pedir el Plan B\./);

  await ronda({ 1: 1.6, 2: 1.5 });
  a = await ultimo();
  assert.equal(a.nivel, "normal"); assert.equal(a.titulo, "Volvió a la normalidad"); assert.deepEqual(a.para, ["admin", "visor", "carga"]);
});

test("subida rápida (30 cm o más en una hora) avisa aunque falte mucho para el crítico", async () => {
  await uno("select cerrar_evento()");
  await ronda({ 1: 2.0, 2: 2.0 }, 40);
  await ronda({ 1: 1.7, 2: 2.0 }, 0);          // 30 cm en 40 min = 45 cm/h
  const a = await ultimo();
  assert.equal(a.nivel, "atencion");
  assert.match(a.texto, /BR 1 a 100 cm del crítico, sube 45 cm\/h/);
});

test("desborde: en una ronda o como novedad, urgente; planes: aviso informativo", async () => {
  await ronda({ 1: 0.3, 2: 1.5 }, 0, { 1: true });
  let a = await ultimo();
  assert.equal(a.nivel, "desborde"); assert.equal(a.urgente, true); assert.match(a.texto, /BR 1 desborda/);
  await novedad("desborde", { br: 2, txt: "agua en la calzada" });
  a = await ultimo();
  assert.equal(a.nivel, "desborde"); assert.equal(a.enviar, false);   // ya estaba en desborde: no se repite
  await novedad("a_inicio");
  a = await ultimo();
  assert.equal(a.nivel, "plan"); assert.equal(a.titulo, "Empezó el Plan A"); assert.match(a.texto, /predio Oltra a las \d\d:\d\d\./);
  await novedad("b_pedido");                   // tipos viejos del Plan B: sin aviso
  assert.equal((await ultimo()).id, a.id);
});

test("cargas atrasadas (más de 3 h) y mensajes pegados no generan avisos", async () => {
  await uno("select cerrar_evento()");
  const antes = await cuantos();
  await ronda({ 1: 0.5, 2: 0.5 }, 5 * 60);
  assert.equal(await cuantos(), antes);
});

test("la cola: cada aviso sale una vez, a los celulares que corresponden", async () => {
  await db.exec("update avisos set enviado_en = now() where enviado_en is null");   // lo de las pruebas anteriores
  await uno("select cerrar_evento()");
  await ronda({ 1: 1.5, 2: 1.5 });              // inicio: sólo DIRCAS
  await ronda({ 1: 0.9, 2: 1.5 });              // alerta: todos
  const lista = await uno("select avisos_tomar()");
  assert.deepEqual(lista.map((a) => [a.nivel, a.destinos.length]), [["inicio", 1], ["atencion", 3]]);
  assert.deepEqual(await uno("select avisos_tomar()"), []);
  await uno("select avisos_resultado($1, 2, 1, array[$2]::bigint[], 'HTTP 410')", [lista[1].id, lista[1].destinos[0].id]);
  assert.equal(await uno("select count(*)::int from avisos_suscripciones where activa"), 2);
  assert.equal(await uno("select enviados from avisos where id = $1", [lista[1].id]), 2);
});

test("aviso de prueba: sólo a ese celular y uno por minuto", async () => {
  const ep = "https://push.ejemplo.com/s/3-abcdefghijklmnop";
  assert.deepEqual(await comoAnon("select app_avisos_prueba($1, $2)", [ADMIN, ep]), { pedida: true });
  await assert.rejects(comoAnon("select app_avisos_prueba($1, $2)", [ADMIN, ep]), /Esperá un minuto/);
  const lista = await uno("select avisos_tomar()");
  assert.equal(lista.length, 1); assert.equal(lista[0].nivel, "prueba"); assert.equal(lista[0].destinos.length, 1);
  assert.equal(lista[0].destinos[0].endpoint, ep);
  await assert.rejects(comoAnon("select app_avisos_prueba($1, $2)", [ADMIN, "https://push.ejemplo.com/no-existe-123456"]), /no tiene los avisos activados/);
});

test("un problema con los avisos nunca impide guardar una ronda", async () => {
  await uno("select cerrar_evento()");
  await db.exec("update avisos_ajustes set valor = 'no es un número' where clave = 'alerta_m'");
  try {
    const r = await ronda({ 1: 1.0, 2: 1.0 });
    assert.equal(r.guardadas, 2);
  } finally {
    await db.exec("update avisos_ajustes set valor = '0.30' where clave = 'alerta_m'");
  }
});

test("ronda cargada tarde (08/12/2026): el aviso dice cuándo se midió y cuándo se cargó", async () => {
  await uno("select cerrar_evento()");
  await ronda({ 1: 0.68, 2: 1.5 }, 55);         // medida hace 55 min, cargada ahora
  const a = await ultimo();
  assert.equal(a.nivel, "critico");
  assert.match(a.texto, /Ronda de las (\d\d:\d\d), cargada a las (\d\d:\d\d)\.$/);
  const [, med, car] = a.texto.match(/Ronda de las (\d\d:\d\d), cargada a las (\d\d:\d\d)/);
  assert.notEqual(med, car);
  await uno("select cerrar_evento()");
  await ronda({ 1: 0.68, 2: 1.5 }, 10);         // 10 min: no se aclara
  assert.match((await ultimo()).texto, /Ronda de las \d\d:\d\d\.$/);
});

test("el visor recibe la hora en que cada medición llegó a la base (rec)", async () => {
  const d = await comoAnon("select app_datos($1)", [VISOR]);
  const m = d.mediciones.at(-1);
  assert.ok(m.rec >= m.t, "rec tiene que ser igual o posterior a t");
  const vieja = d.mediciones.find((x) => x.rec - x.t > 50 * 60000);
  assert.ok(vieja, "la ronda medida hace 55 min llega con rec ~55 min después");
});
