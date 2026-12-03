// Recolector del pronóstico: cómo convierte la respuesta de Open-Meteo para la base.
import test from "node:test";
import assert from "node:assert/strict";
import { armarPuntos, PUNTOS } from "../herramientas/pronostico.mjs";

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
