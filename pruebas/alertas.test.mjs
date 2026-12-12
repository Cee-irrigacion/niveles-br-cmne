// Pruebas de las alertas de tormenta y viento de AEMSA: lector de la página (herramientas/alertas_aemsa.mjs),
// regla de zona (Logica.alertaAemsa) y la parte de la base (base/11_alertas_aemsa.sql). Valores de ejemplo con la
// forma real de la página (vista el 12/12/2026).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { leerPagina } from "../herramientas/alertas_aemsa.mjs";

const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const L = createRequire(import.meta.url)("../src/logica.js");

const bloque = (dia, interior) => `<div class="row p-3 my-4 border rounded"><div class="col-12"><p class="text-latoregular">\n ${dia}\n </p></div>
  <div class="col-12 text-white ">${interior}</div></div>`;
const PAGINA = "<html><body>" +
  bloque("Viernes 11-12-26", '<div class="alerta-situacion text-lh-1p2rem"><p> Hora de emisión: 7:20</p><p>Lloviznas débiles.</p><p>Alerta Amarilla por tormentas en el este y sur provincial. Se estima precipitación acumulada entre 30 y 50 mm.</p></div>') +
  bloque("Martes 08-12-26", `<div class="d-flex"><span class="alerta-gravedad alerta-gravedad-moderado">Tormentas: Moderado</span>
      <span class="alerta-gravedad alerta-gravedad-moderado">Vientos: Moderado</span></div>
      <div><p class="mb-1">Áreas afectadas:</p><ul><li>Godoy Cruz</li><li>Guaymallén</li><li>San Rafael</li></ul></div>
      <div class="alerta-situacion text-lh-1p2rem"><p>Hora de emisión: 6:50</p><p>Alerta Naranja por tormentas en casi toda la provincia: se estima precipitación acumulada entre 50 y 90 mm, ráfagas fuertes del viento.</p></div>`) +
  bloque("Lunes 07-12-26", '<div class="alerta-situacion"><p>Hora de emisión: 7:00</p><p>Caluroso e inestable.</p></div>') +
  "</body></html>";

test("lee los días de la página: fecha, nivel, gravedades, departamentos y texto", () => {
  const d = leerPagina(PAGINA);
  assert.deepEqual(d.map((x) => [x.fecha, x.nivel, x.tormentas, x.areas.length]),
    [["2026-12-11", "amarilla", null, 0], ["2026-12-08", "naranja", "Moderado", 3], ["2026-12-07", null, null, 0]]);
  assert.equal(d[1].vientos, "Moderado");
  assert.match(d[0].texto, /^Hora de emisión: 7:20 Lloviznas débiles\. Alerta Amarilla/);
  assert.deepEqual(leerPagina("<html>otra cosa</html>"), []);
});

test("la alerta incluye la zona de la colectora sólo si nombra el Gran Mendoza o sus departamentos", () => {
  const dias = leerPagina(PAGINA);
  const a = L.alertaAemsa({ t: 0, dias }, Date.parse("2026-12-08T12:00:00-03:00"));
  assert.deepEqual(a.dias.map((x) => [x.fecha, x.afecta]), [["2026-12-11", false], ["2026-12-08", true], ["2026-12-07", false]]);
  assert.equal(a.hoy.fecha, "2026-12-08");
  assert.deepEqual([a.hoy.nivel, a.hoy.por, a.hoy.mm], ["naranja", "tormentas", [50, 90]]);
  // Por la frase, sin lista de departamentos.
  const b = L.alertaAemsa({ dias: [{ fecha: "2026-12-10", nivel: "amarilla", areas: [], texto: "Alerta Amarilla por tormentas en el Gran Mendoza, Valle de Uco y este." }] }, Date.parse("2026-12-10T08:00:00-03:00"));
  assert.equal(b.hoy.afecta, true);
  // Sin alerta del día, «hoy» es null; sin datos, null.
  assert.equal(L.alertaAemsa({ dias }, Date.parse("2026-12-12T08:00:00-03:00")).hoy, null);
  assert.equal(L.alertaAemsa(null, 0), null);
});

test("base: el recolector guarda cada versión una vez y la app lee la última de cada día", async () => {
  const db = new PGlite({ extensions: { pgcrypto } });
  await db.exec("create role anon nologin; create role authenticated nologin;");
  for (const f of ["01_esquema", "02_capas", "03_fotos", "04_lluvia", "05_pronostico", "06_modelo", "07_contingencias", "08_foto_novedad", "09_avisos", "10_cargada_tarde", "11_alertas_aemsa"])
    await db.exec(fs.readFileSync(path.join(RAIZ, "base", f + ".sql"), "utf8"));
  const uno = async (sql, p = []) => Object.values((await db.query(sql, p)).rows[0])[0];
  const comoAnon = async (sql, p = []) => { await db.exec("set role anon"); try { return await uno(sql, p); } finally { await db.exec("reset role"); } };
  const SENSOR = await uno("select crear_clave('sensor', 'Recolector de alertas')");
  const VISOR = await uno("select crear_clave('visor', 'Visor')");
  const hoy = await uno("select to_char((now() at time zone 'America/Argentina/Mendoza')::date, 'YYYY-MM-DD')");
  const dia = (texto, nivel = "amarilla") => ({ fecha: hoy, nivel, tormentas: "Moderado", vientos: null, areas: ["Guaymallén"], texto });
  assert.deepEqual(await comoAnon("select app_cargar_alertas_aemsa($1, $2::jsonb)", [SENSOR, JSON.stringify([dia("Hora de emisión: 7:00. Alerta Amarilla.")])]), { guardadas: 1 });
  assert.deepEqual(await comoAnon("select app_cargar_alertas_aemsa($1, $2::jsonb)", [SENSOR, JSON.stringify([dia("Hora de emisión: 7:00. Alerta Amarilla.")])]), { guardadas: 0 });
  await comoAnon("select app_cargar_alertas_aemsa($1, $2::jsonb)", [SENSOR, JSON.stringify([dia("Hora de emisión: 18:50. Alerta Naranja.", "naranja")])]);
  const r = await comoAnon("select app_alertas_aemsa($1)", [VISOR]);
  assert.deepEqual(r.dias.map((x) => [x.fecha, x.nivel, x.areas]), [[hoy, "naranja", ["Guaymallén"]]]);
  await assert.rejects(comoAnon("select app_cargar_alertas_aemsa($1, '[]'::jsonb)", [VISOR]), /Clave incorrecta/);
  await assert.rejects(comoAnon("select count(*) from alertas_aemsa"), /permission denied/);
  // Un nivel que no existe no se guarda.
  assert.deepEqual(await comoAnon("select app_cargar_alertas_aemsa($1, $2::jsonb)", [SENSOR, JSON.stringify([dia("x", "violeta")])]), { guardadas: 0 });
});
