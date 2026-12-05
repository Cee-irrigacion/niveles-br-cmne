// Recolector del pronóstico de lluvia: baja de Open-Meteo la lluvia hora por hora de las
// próximas 48 h en cuatro puntos del Gran Mendoza y la guarda en la base (app_cargar_pronostico,
// base/05_pronostico.sql). Lo corre GitHub Actions cada hora (.github/workflows/pronostico.yml).
//
// Uso:  CLAVE=<clave de sensor> node herramientas/pronostico.mjs
//       BASE=http://127.0.0.1:8766 CLAVE=... node herramientas/pronostico.mjs   (servidor de prueba)
// Sin BASE usa la dirección y la clave pública de conexion.json.
//
// Open-Meteo: gratis, sin clave, licencia CC BY 4.0 (open-meteo.com). Los puntos son centros de
// barrio genéricos, no ubicaciones de bocas. El modelo tiene celdas de ~10 km.
// Luján va aparte porque su red (la municipal, que entrega en los puntos de vuelco de Maipú, y la de
// Chacras y La Puntilla) llega a la Colectora Noreste por la cabecera, aguas arriba de todas las bocas:
// lo que llueve ahí también las carga, con varias horas de demora (CONFIG.DEMORA_PUNTO_H en logica.js).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
export const PUNTOS = [
  { punto: "Ciudad y Las Heras", lat: -32.89, lon: -68.845 },
  { punto: "Godoy Cruz y Maipú", lat: -32.95, lon: -68.81 },
  { punto: "Guaymallén", lat: -32.89, lon: -68.74 },
  { punto: "Luján y Chacras", lat: -33.02, lon: -68.87 },
];
const HORAS = 48;
// Pronóstico por conjuntos (modelo lluvia → bocas, base/06_modelo.sql): los puntos de las zonas de la cuenca
// de la colectora (CONFIG.ZONA_PUNTO en src/logica.js) y los modelos con miembros que cubren Mendoza.
export const PUNTOS_CONJUNTO = ["Guaymallén", "Godoy Cruz y Maipú", "Luján y Chacras"];
const MODELOS_CONJUNTO = ["ecmwf_ifs025", "ncep_gefs025", "icon_seamless", "gem_global"];

// Respuesta de Open-Meteo (una por punto, con timeformat=unixtime) → lo que espera la base.
// Arranca en la hora actual: las horas ya pasadas no se guardan.
export function armarPuntos(respuestas, ahoraMs) {
  const desde = Math.floor(ahoraMs / 3600000) * 3600;
  return PUNTOS.map((p, k) => {
    const h = respuestas[k] && respuestas[k].hourly;
    if (!h || !Array.isArray(h.time) || !Array.isArray(h.precipitation)) throw new Error("Open-Meteo no devolvió la lluvia de " + p.punto);
    const i0 = h.time.findIndex((t) => t >= desde);
    if (i0 < 0) throw new Error("Open-Meteo no trae horas futuras para " + p.punto);
    const fin = Math.min(h.time.length, i0 + HORAS);
    return {
      ...p,
      inicio: h.time[i0],
      mm: h.precipitation.slice(i0, fin).map((x) => (x == null ? 0 : Math.round(x * 10) / 10)),
      prob: (h.precipitation_probability || []).slice(i0, fin).map((x) => (x == null ? null : Math.round(x))),
    };
  });
}

// Respuesta del ensemble de Open-Meteo (una por punto) → [{punto, inicio, modelos: {nombre: [[mm por hora] por miembro]}}].
// Las claves vienen como precipitation_<modelo> (miembro de control) y precipitation_memberNN_<modelo>.
export function armarMiembros(respuestas, ahoraMs) {
  const desde = Math.floor(ahoraMs / 3600000) * 3600;
  const pts = PUNTOS.filter((p) => PUNTOS_CONJUNTO.includes(p.punto));
  return pts.map((p, k) => {
    const h = respuestas[k] && respuestas[k].hourly;
    if (!h || !Array.isArray(h.time)) throw new Error("Open-Meteo no devolvió el conjunto de " + p.punto);
    const i0 = h.time.findIndex((t) => t >= desde);
    if (i0 < 0) throw new Error("El conjunto no trae horas futuras para " + p.punto);
    const fin = Math.min(h.time.length, i0 + HORAS), modelos = {};
    Object.keys(h).sort().forEach((clave) => {
      const m = clave.match(/^precipitation(?:_member(\d+))?_(.+)$/);
      if (!m || !Array.isArray(h[clave])) return;
      const nombre = m[2].replace(/_(ensemble|eps)$/, "");
      const v = h[clave].slice(i0, fin);
      if (!v.some((x) => x != null)) return;               // miembro sin datos
      (modelos[nombre] = modelos[nombre] || []).push(v.map((x) => (x == null ? 0 : Math.round(x * 10) / 10)));
    });
    return { punto: p.punto, inicio: h.time[i0], modelos };
  });
}

async function principal() {
  const conexion = JSON.parse(fs.readFileSync(path.join(RAIZ, "conexion.json"), "utf8"));
  const base = (process.env.BASE || conexion.url).replace(/\/+$/, "");
  const publica = process.env.BASE ? "prueba-local" : conexion.clavePublica;
  const clave = process.env.CLAVE;
  if (!clave) { console.log("::notice::Falta la clave de sensor (secret CLAVE_SENSOR_PRONOSTICO o CLAVE_SENSOR_LLUVIA). No se guarda nada."); return; }

  const q = new URLSearchParams({
    latitude: PUNTOS.map((p) => p.lat).join(","), longitude: PUNTOS.map((p) => p.lon).join(","),
    hourly: "precipitation,precipitation_probability", timeformat: "unixtime", timezone: "GMT",
    forecast_days: "3", models: "best_match",
  });
  // GitHub comparte direcciones entre muchos usuarios y Open-Meteo a veces corta por límite diario (429, visto el
  // 04/12/2026): se reintenta una vez y, si sigue, se avisa sin error. La app ya marca el pronóstico viejo.
  let r;
  for (let intento = 0; intento < 2; intento++) {
    if (intento) await new Promise((ok) => setTimeout(ok, 90000));
    r = await fetch("https://api.open-meteo.com/v1/forecast?" + q, { headers: { "User-Agent": "niveles-br-cmne" }, signal: AbortSignal.timeout(30000) });
    if (r.status !== 429) break;
  }
  if (r.status === 429) { console.log("::warning::Open-Meteo no atiende por límite de consultas (429). Queda el pronóstico anterior."); return; }
  if (!r.ok) throw new Error("Open-Meteo respondió " + r.status + ": " + (await r.text()).slice(0, 200));
  let j = await r.json();
  if (!Array.isArray(j)) j = [j];
  const puntos = armarPuntos(j, Date.now());
  puntos.forEach((p) => console.log(p.punto + ": " + p.mm.length + " h, máx " + Math.max(...p.mm) + " mm/h, total " + Math.round(p.mm.reduce((a, b) => a + b, 0) * 10) / 10 + " mm"));

  const g = await fetch(base + "/rest/v1/rpc/app_cargar_pronostico", {
    method: "POST", headers: { apikey: publica, "Content-Type": "application/json" },
    body: JSON.stringify({ p_clave: clave, p_puntos: puntos, p_fuente: "Open-Meteo" }), signal: AbortSignal.timeout(30000),
  });
  const txt = await g.text();
  // Si la base todavía no tiene esta parte (falta correr base/05_pronostico.sql) se avisa sin fallar,
  // para que GitHub no mande un correo de error cada hora.
  if (g.status === 404 || /PGRST202|42883/.test(txt)) { console.log("::warning::La base todavía no tiene el pronóstico: falta correr base/05_pronostico.sql en Supabase."); return; }
  console.log("Base: HTTP " + g.status + " · " + txt.slice(0, 200));
  if (!g.ok) process.exitCode = 1;

  // Pronóstico por conjuntos para el modelo lluvia → bocas. Si falla, no tumba lo anterior.
  try {
    const pts = PUNTOS.filter((p) => PUNTOS_CONJUNTO.includes(p.punto));
    const qe = new URLSearchParams({
      latitude: pts.map((p) => p.lat).join(","), longitude: pts.map((p) => p.lon).join(","),
      hourly: "precipitation", timeformat: "unixtime", timezone: "GMT", forecast_days: "3", models: MODELOS_CONJUNTO.join(","),
    });
    const re = await fetch("https://ensemble-api.open-meteo.com/v1/ensemble?" + qe, { headers: { "User-Agent": "niveles-br-cmne" }, signal: AbortSignal.timeout(60000) });
    if (!re.ok) throw new Error("Open-Meteo (conjuntos) respondió " + re.status);
    let je = await re.json(); if (!Array.isArray(je)) je = [je];
    const miembros = armarMiembros(je, Date.now());
    miembros.forEach((p) => console.log(p.punto + ": " + Object.entries(p.modelos).map(([k, v]) => k + " " + v.length).join(", ")));
    const gm = await fetch(base + "/rest/v1/rpc/app_cargar_miembros", {
      method: "POST", headers: { apikey: publica, "Content-Type": "application/json" },
      body: JSON.stringify({ p_clave: clave, p_puntos: miembros }), signal: AbortSignal.timeout(60000),
    });
    const tm = await gm.text();
    if (gm.status === 404 || /PGRST202|42883/.test(tm)) console.log("::warning::La base todavía no tiene el modelo lluvia → bocas: falta correr base/06_modelo.sql en Supabase.");
    else { console.log("Conjuntos: HTTP " + gm.status + " · " + tm.slice(0, 200)); if (!gm.ok) process.exitCode = 1; }
  } catch (e) { console.log("::warning::No se pudo guardar el pronóstico por conjuntos: " + e.message); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  principal().catch((e) => { console.error(e.message); process.exitCode = 1; });
}
