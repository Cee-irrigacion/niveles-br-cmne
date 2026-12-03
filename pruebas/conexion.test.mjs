// Pruebas del módulo de conexión (src/conexion.js) con una base simulada.
// Uso: node --test pruebas/conexion.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const Conexion = require("../src/conexion.js");

function almacen() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), _m: m };
}
// Base simulada: responde a las funciones app_* y registra las llamadas.
function base() {
  const b = { red: true, llamadas: [], guardadas: new Set(), clave: "ABCDEFGHJKLM" };
  b.fetch = async (url, opc) => {
    if (!b.red) throw new TypeError("Failed to fetch");
    const fn = url.split("/rpc/")[1], a = JSON.parse(opc.body);
    b.llamadas.push({ fn, a, apikey: opc.headers.apikey });
    const ok = (x) => ({ ok: true, status: 200, text: async () => JSON.stringify(x) });
    const mal = (st, code, message) => ({ ok: false, status: st, text: async () => JSON.stringify({ code, message }) });
    if (a.p_clave !== b.clave) return mal(401, "28000", "Clave incorrecta.");
    if (fn === "app_entrar") return ok({ tipo: "carga", etiqueta: "Cuadrilla" });
    if (fn === "app_capas") return ok(a.p_version === 1 ? { version: 1 } : { version: 1, calles: [], planes: {} });
    if (fn === "app_datos") return ok({ bocas: [], mediciones: [], novedades: [], evento: null });
    if (fn === "app_cargar_ronda") {
      if (a.p_items.some((x) => x.d > 10)) return mal(400, "P0001", "BR 8: 85 m es más que la profundidad de la boca.");
      let n = 0; a.p_items.forEach((x) => { if (!b.guardadas.has(x.cliente_id)) { b.guardadas.add(x.cliente_id); n++; } });
      return ok({ guardadas: n });
    }
    if (fn === "app_cargar_novedad") return ok({ guardada: true });
    if (fn === "app_fotos" && b.conFotos) return ok({ fotos: [{ id: 5, med: 9, br: 8 }], gps: [] });
    if (fn === "app_cargar_foto") return ok({ guardada: true });
    if (fn === "app_lluvia" && b.conFotos) return ok({ fuente: "AEMSA", estaciones: [], lecturas: [] });
    if (fn === "app_pronostico" && b.conFotos) return ok({ fuente: "Open-Meteo", t: 1, puntos: [] });
    return mal(404, "42883", "no existe");
  };
  return b;
}
const crear = (b, A = almacen()) => Conexion.crear({ url: "https://ejemplo.supabase.co/rest/v1/", clavePublica: "sb_publishable_x", almacen: A, fetch: b.fetch });
const ronda = (d) => ({ tipo: "ronda", args: { p_por: "Técnico", p_medido_en: "2026-12-02T12:00:00Z", p_items: [{ cliente_id: Conexion.uuid(), br: 8, d }] } });

test("arma bien la dirección y manda la clave pública", async () => {
  const b = base(), c = crear(b);
  await c.entrar(b.clave, "Técnico");
  assert.equal(b.llamadas[0].fn, "app_entrar");
  assert.equal(b.llamadas[0].apikey, "sb_publishable_x");
  assert.deepEqual(c.sesion(), { clave: b.clave, tipo: "carga", etiqueta: "Cuadrilla", nombre: "Técnico" });
});

test("una clave equivocada se distingue de la falta de señal", async () => {
  const b = base(), c = crear(b);
  await assert.rejects(c.entrar("XXXX-XXXX-XXXX"), (e) => e.clave && !e.red);
  b.red = false;
  await assert.rejects(c.entrar(b.clave), (e) => e.red && !e.clave);
  assert.equal(c.sesion(), null);
});

test("sin señal la carga queda en la cola y sale sola cuando vuelve", async () => {
  const b = base(), A = almacen(), c = crear(b, A);
  await c.entrar(b.clave, "Técnico");
  b.red = false;
  const id = c.encolar(ronda(1.2));
  let r = await c.enviar();
  assert.deepEqual([r.enviados, r.pendientes, r.red], [0, 1, true]);
  assert.equal(c.cola()[0].idCola, id);
  // Otro arranque de la app (misma memoria del celular): la cola sigue ahí.
  const c2 = crear(b, A);
  b.red = true;
  r = await c2.enviar();
  assert.deepEqual([r.enviados, r.pendientes], [1, 0]);
  assert.equal(c2.cola().length, 0);
  assert.equal(b.guardadas.size, 1);
});

test("lo que la base rechaza queda marcado y no frena lo demás", async () => {
  const b = base(), c = crear(b);
  await c.entrar(b.clave, "Técnico");
  c.encolar(ronda(85)); c.encolar(ronda(1.5));
  const r = await c.enviar();
  assert.deepEqual([r.enviados, r.rechazados], [1, 1]);
  const q = c.cola();
  assert.equal(q.length, 1);
  assert.equal(q[0].estado, "rechazado");
  assert.match(q[0].error, /profundidad/);
  c.quitar(q[0].idCola);
  assert.equal(c.cola().length, 0);
});

test("si la clave dejó de valer, la cola no se pierde", async () => {
  const b = base(), c = crear(b);
  await c.entrar(b.clave, "Técnico");
  c.encolar(ronda(1.2));
  b.clave = "OTRA-CLAV-EEEE";
  const r = await c.enviar();
  assert.equal(r.clave, true);
  assert.equal(c.cola()[0].estado, "pendiente");
});

test("sin señal, actualizar devuelve la última copia guardada", async () => {
  const b = base(), c = crear(b);
  await c.entrar(b.clave, "Técnico");
  const r1 = await c.actualizar();
  assert.equal(r1.enLinea, true);
  assert.ok(r1.datos.recibido);
  b.red = false;
  const r2 = await c.actualizar();
  assert.deepEqual([r2.enLinea, r2.datos.recibido, r2.capas.version], [false, r1.datos.recibido, 1]);
  // Las capas no se vuelven a bajar si no cambiaron.
  b.red = true; b.llamadas = [];
  await c.actualizar();
  assert.deepEqual(b.llamadas.find((x) => x.fn === "app_capas").a.p_version, 1);
});

test("dos envíos a la vez no mandan dos veces lo mismo", async () => {
  const b = base(), c = crear(b);
  await c.entrar(b.clave, "Técnico");
  c.encolar(ronda(1.1));
  await Promise.all([c.enviar(), c.enviar()]);
  assert.equal(b.llamadas.filter((x) => x.fn === "app_cargar_ronda").length, 1);
});

test("salir borra la clave y la copia, pero no lo que falta enviar", async () => {
  const b = base(), c = crear(b);
  await c.entrar(b.clave, "Técnico");
  await c.actualizar();
  b.red = false; c.encolar(ronda(1.3)); await c.enviar();
  c.salir();
  assert.equal(c.sesion(), null);
  assert.deepEqual(c.copia(), { datos: null, capas: null, modelo: null });
  assert.equal(c.cola().length, 1);
});

test("los identificadores son UUID válidos y distintos", () => {
  const a = new Set(Array.from({ length: 200 }, () => Conexion.uuid()));
  assert.equal(a.size, 200);
  for (const u of a) assert.match(u, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

test("la clave se limpia: comillas, espacios, minúsculas y guiones largos no molestan", async () => {
  for (const escrita of ["abcd-efgh-jklm", " \"ABCD–EFGH—JKLM\" ", "ABCD EFGH JKLM", "‘abcd‑efgh‑jklm’"]) {
    const b = base(), c = crear(b);
    await c.entrar(escrita, "Técnico");
    assert.equal(b.llamadas[0].a.p_clave, "ABCDEFGHJKLM");
  }
  assert.equal(Conexion.limpiarClave("k7mp-q2xr-9wta"), "K7MPQ2XR9WTA");
});

test("fotos y ubicaciones: llegan con los datos, y si la base no las tiene la app anda igual", async () => {
  const b = base(), c = crear(b);
  await c.entrar(b.clave, "Técnico");
  let r = await c.actualizar();
  assert.deepEqual([r.enLinea, r.datos.extras, r.datos.lluvia, r.datos.pronostico], [true, null, null, null]);
  b.conFotos = true;
  r = await c.actualizar();
  assert.equal(r.datos.extras.fotos[0].id, 5);
  assert.equal(r.datos.lluvia.fuente, "AEMSA");
  assert.equal(r.datos.lluviaAhora.fuente, "AEMSA");
  assert.equal(r.datos.pronostico.fuente, "Open-Meteo");
});

test("si el celular no tiene lugar, encolar avisa y no se pierde en silencio", async () => {
  const b = base(), A = almacen(), lleno = { ...A, setItem: (k, v) => { if (String(v).length > 3000) throw new Error("QuotaExceededError"); A.setItem(k, v); } };
  const c = crear(b, lleno);
  await c.entrar(b.clave, "Técnico");
  c.encolar(ronda(1.2));
  assert.throws(() => c.encolar({ tipo: "foto", args: { p_por: "Técnico", p_f: { datos: "x".repeat(5000) } } }), (e) => e.lleno === true);
  assert.equal(c.cola().length, 1);
  const r = await c.enviar();
  assert.equal(r.enviados, 1);
});
