// Recolector del pronóstico: cómo convierte la respuesta de Open-Meteo para la base.
import test from "node:test";
import assert from "node:assert/strict";
import { armarPuntos, armarMiembros, PUNTOS, PUNTOS_CONJUNTO } from "../herramientas/pronostico.mjs";

test("arranca en la hora actual, guarda hasta 48 h y redondea a 0,1 mm", () => {
  const h0 = Date.UTC(2027, 0, 15, 0) / 1000;
  const time = Array.from({ length: 72 }, (_, i) => h0 + i * 3600);
  const resp = PUNTOS.map(() => ({ hourly: { time, precipitation: time.map((_, i) => (i === 13 ? 2.345 : i === 14 ? null : 0)), precipitation_probability: time.map(() => 30) } }));
  const p = armarPuntos(resp, Date.UTC(2027, 0, 15, 12, 40));
  assert.equal(p.length, PUNTOS.length);
  assert.equal(p[0].inicio, h0 + 12 * 3600);
  assert.equal(p[0].mm.length, 48);
  assert.deepEqual(p[0].mm.slice(0, 3), [0, 2.3, 0]);
  assert.equal(p[0].prob[0], 30);
  assert.throws(() => armarPuntos([{}], Date.now()), /no devolvió/);
});

test("conjuntos: separa los miembros por modelo, arranca en la hora actual y deja afuera los miembros vacíos", () => {
  const h0 = Date.UTC(2027, 0, 15, 0) / 1000;
  const time = Array.from({ length: 72 }, (_, i) => h0 + i * 3600);
  const lleno = (v) => time.map(() => v);
  const hourly = { time, precipitation_ecmwf_ifs025_ensemble: lleno(0.04), precipitation_member01_ecmwf_ifs025_ensemble: lleno(1.26),
    precipitation_ncep_gefs025: lleno(0), precipitation_member01_ncep_gefs025: time.map(() => null), precipitation_member02_icon_seamless_eps: lleno(2) };
  const p = armarMiembros(PUNTOS_CONJUNTO.map(() => ({ hourly })), Date.UTC(2027, 0, 15, 12, 40));
  assert.deepEqual(p.map((x) => x.punto), PUNTOS.filter((x) => PUNTOS_CONJUNTO.includes(x.punto)).map((x) => x.punto));
  assert.equal(p[0].inicio, h0 + 12 * 3600);
  assert.deepEqual(Object.keys(p[0].modelos).sort(), ["ecmwf_ifs025", "icon_seamless", "ncep_gefs025"]);
  assert.equal(p[0].modelos.ecmwf_ifs025.length, 2);
  assert.equal(p[0].modelos.ecmwf_ifs025[1].length, 48);
  assert.equal(p[0].modelos.ecmwf_ifs025[1][0], 1.3);
  assert.equal(p[0].modelos.ncep_gefs025.length, 1);       // el miembro sin datos no cuenta
  assert.throws(() => armarMiembros([{}], Date.now()), /no devolvió/);
});
