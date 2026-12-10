// Recolector de Contingencias: qué toma del feed de estaciones y del pronóstico oficial.
import test from "node:test";
import assert from "node:assert/strict";
import { elegir, resumir, dias, ESTACIONES } from "../herramientas/contingencias.mjs";

const reg = (estacion, fechaIngles, precipitacion) => ({ estacion: String(estacion), Nombre: "x", fechaIngles, precipitacion, lat: "-32.8", lng: "-68.6" });

test("elige sólo las estaciones de la lista y les pone el nombre bien escrito", () => {
  const e = elegir([reg(16, "2026-12-04 10:59:00", "0"), reg(5, "2026-12-04 10:59:00", "2"), reg(12, "2026-12-04 11:00", "0"), reg(14, "", "1"), reg(58, "2026-12-04 11:00", "3")]);
  assert.deepEqual(e.map((x) => [x.id, x.nombre, x.t]), [[16, "Las Violetas", "2026-12-04 10:59:00"], [12, "Perdriel", "2026-12-04 11:00:00"]]);
  assert.equal(Object.keys(ESTACIONES).length, 3);   // 10/12/2026: sin Los Álamos ni Isla Chica
  assert.throws(() => elegir({ error: "Acceso denegado" }), /lista/);
});

test("de varias vueltas guarda los registros con lluvia y el último de cada estación, sin repetir", () => {
  const v = (t, mm) => elegir([reg(16, "2026-12-04 " + t + ":00", mm)])[0];
  const r = resumir([v("10:50", "0"), v("10:51", "0,4"), v("10:51", "0,4"), v("10:53", "0"), v("10:52", "1.2")]);
  assert.deepEqual(r.map((x) => [x.t.slice(11, 16), x.mm]), [["10:51", "0,4"], ["10:52", "1.2"], ["10:53", "0"]]);
});

test("del pronóstico oficial deja afuera el ícono en HTML", () => {
  const d = dias([{ id: 1, fecha: "2026-12-04", pronostico: "Tormentas.", maxima: 26, minima: 15, cdc: 2, alerta: 0, imagenNombre: "Inestable", imagenIcono: "<i></i>" }]);
  assert.deepEqual(Object.keys(d[0]), ["id", "fecha", "pronostico", "maxima", "minima", "alerta", "imagenNombre"]);
  assert.throws(() => dias({}), /lista/);
});
