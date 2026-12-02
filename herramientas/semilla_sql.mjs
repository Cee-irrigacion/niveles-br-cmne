// Arma el SQL de la carga inicial a partir de los datos de trabajo (que no están en el repositorio):
//   privado/02_bocas.sql     ← datos/datos_base.json  (bocas BR 8–40 con coordenadas y niveles críticos)
//   privado/03_historico.sql ← src/semilla.js         (mediciones y novedades del evento del 30/11 y 01/12/2026)
// Se pegan en el SQL Editor de Supabase DESPUÉS de base/01_esquema.sql. Se pueden correr de nuevo sin duplicar.
// Uso: node herramientas/semilla_sql.mjs
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
for (const f of ["datos/datos_base.json", "src/semilla.js"]) {
  if (!fs.existsSync(path.join(RAIZ, f))) {
    console.error("Falta " + f + ". Los datos reales no están en el repositorio.");
    process.exit(1);
  }
}
const base = JSON.parse(fs.readFileSync(path.join(RAIZ, "datos/datos_base.json"), "utf8"));
const S = require(path.join(RAIZ, "src/semilla.js"));

const txt = (v) => (v == null || v === "" ? "null" : "'" + String(v).replace(/'/g, "''") + "'");
const num = (v) => (v == null || Number.isNaN(Number(v)) ? "null" : String(Number(v)));
const hora = (ms) => "'" + new Date(ms).toISOString() + "'";
// Identificador estable: si el archivo se corre dos veces, no duplica.
const uuid = (s) => {
  const h = crypto.createHash("sha1").update("niveles-br-cmne:" + s).digest("hex");
  return `'${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}'`;
};

// --- Bocas ---
const filas = base.bocas.map((b) => "  (" + [
  b.br, num(b.mslink), num(b.lon), num(b.lat), num(b.prog), txt(b.progFuente),
  num(b.prof), num(b.cota), num(b.crit), txt(b.plan), txt(b.ubic), b.mon ? "true" : "false",
].join(", ") + ")");
const bocas = [
  "-- Bocas de registro BR 8–40 de la Colectora Máxima Noreste.",
  "-- " + base.meta.fuente_bocas,
  "-- Generado el " + new Date().toISOString().slice(0, 10) + " con herramientas/semilla_sql.mjs. No editar a mano.",
  "insert into bocas (br, mslink, lon, lat, progresiva_m, progresiva_fuente, profundidad_m, cota_terreno_m,",
  "                   nivel_critico_m, plan, ubicacion, monitoreada) values",
  filas.join(",\n"),
  "on conflict (br) do update set mslink = excluded.mslink, lon = excluded.lon, lat = excluded.lat,",
  "  progresiva_m = excluded.progresiva_m, progresiva_fuente = excluded.progresiva_fuente,",
  "  profundidad_m = excluded.profundidad_m, cota_terreno_m = excluded.cota_terreno_m,",
  "  nivel_critico_m = excluded.nivel_critico_m, plan = excluded.plan, ubicacion = excluded.ubicacion,",
  "  monitoreada = excluded.monitoreada, actualizado_en = now();",
  "",
  "select count(*) as bocas, count(*) filter (where monitoreada) as monitoreadas from bocas;",
  "",
].join("\n");

// --- Evento histórico ---
const ev = S.evento;
const ultimo = Math.max(...S.mediciones.map((m) => m.t), ...S.novedades.map((n) => n.t));
const fin = ev.fin ?? ultimo + 60 * 60000; // SUPUESTO: se cierra una hora después del último registro.
const nombre = txt(ev.nombre);
const med = S.mediciones.map((m) => "  (" + [
  uuid("m:" + m.id), m.br, hora(m.t), num(m.d), m.des ? "true" : "false", txt(m.obs), "'historico'", txt(m.por),
].join(", ") + ")");
const nov = S.novedades.map((n, i) => "  (" + [
  uuid("n:" + n.t + ":" + n.tipo + ":" + i), txt(n.tipo), hora(n.t), num(n.br), num(n.caudal), num(n.rpm), num(n.vol),
  txt(n.txt), "'historico'", txt(n.por || "AySAM · grupo de WhatsApp"),
].join(", ") + ")");
const historico = [
  "-- " + ev.nombre + ": mediciones y novedades informadas por AySAM en el grupo de WhatsApp.",
  "-- Generado el " + new Date().toISOString().slice(0, 10) + " con herramientas/semilla_sql.mjs. No editar a mano.",
  "-- El evento cierra a las " + new Date(fin).toLocaleString("es-AR", { timeZone: "America/Argentina/Mendoza", hour12: false }) + (ev.fin ? " (fin del Plan A)." : " (supuesto: una hora después del último registro)."),
  "-- Correr después de 02_bocas.sql.",
  "do $$",
  "declare ev integer;",
  "begin",
  "  select id into ev from eventos where nombre = " + nombre + ";",
  "  if ev is null then",
  "    insert into eventos (nombre, inicio, fin, descripcion)",
  "    values (" + nombre + ", " + hora(ev.inicio) + ", " + hora(fin) + ", 'Cargado desde los mensajes del grupo de WhatsApp y la planilla de DIRCAS.')",
  "    returning id into ev;",
  "  end if;",
  "  -- Si el evento ya estaba, se le actualiza el cierre.",
  "  update eventos set fin = " + hora(fin) + " where id = ev and fin is distinct from " + hora(fin) + ";",
  "",
  "  insert into mediciones (cliente_id, br, medido_en, distancia_m, desbordando, observacion, origen, cargado_por, evento_id)",
  "  select v.*, ev from (values",
  med.join(",\n"),
  "  ) as v (cliente_id, br, medido_en, distancia_m, desbordando, observacion, origen, cargado_por)",
  "  on conflict (cliente_id) do nothing;",
  "",
  "  insert into novedades (cliente_id, tipo, ocurrido_en, br, caudal_ls, rpm, volumen_m3, texto, origen, cargado_por, evento_id)",
  "  select v.cliente_id, v.tipo, v.ocurrido_en, v.br::smallint, v.caudal_ls::numeric, v.rpm::integer, v.volumen_m3::numeric,",
  "         v.texto, v.origen, v.cargado_por, ev from (values",
  nov.join(",\n"),
  "  ) as v (cliente_id, tipo, ocurrido_en, br, caudal_ls, rpm, volumen_m3, texto, origen, cargado_por)",
  "  on conflict (cliente_id) do nothing;",
  "end $$;",
  "",
  "select (select count(*) from mediciones where origen = 'historico') as mediciones,",
  "       (select count(*) from novedades  where origen = 'historico') as novedades;",
  "",
].join("\n");

// Las columnas de VALUES llegan como texto o número sin tipo: se tipan las horas y el uuid.
const tipar = (s) => s.replace(/\('([0-9a-f-]{36})'/g, "('$1'::uuid").replace(/'(\d{4}-\d\d-\d\dT[^']+)'/g, "'$1'::timestamptz");

// --- Capas del mapa (requiere base/02_capas.sql) ---
const jsonSql = (o) => { const j = JSON.stringify(o); if (j.includes("$j$")) throw new Error("separador en los datos"); return "$j$" + j + "$j$::jsonb"; };
const capas = [
  "-- Capas del mapa: calles principales (© OpenStreetMap) y recorridos de los planes.",
  "-- Generado el " + new Date().toISOString().slice(0, 10) + " con herramientas/semilla_sql.mjs. No editar a mano.",
  "-- Correr después de base/02_capas.sql.",
  "insert into capas (nombre, datos, fuente) values",
  "  ('calles', " + jsonSql(base.calles) + ", " + txt(base.meta.fuente_calles) + "),",
  "  ('planes', " + jsonSql(base.planes) + ", 'Cloaca Máxima Digital, plan_contingencias_rutas.js')",
  "on conflict (nombre) do update set datos = excluded.datos, fuente = excluded.fuente, actualizado_en = now();",
  "",
  "select nombre, pg_size_pretty(pg_column_size(datos)::bigint) as tamano from capas order by nombre;",
  "",
].join("\n");

fs.mkdirSync(path.join(RAIZ, "privado"), { recursive: true });
fs.writeFileSync(path.join(RAIZ, "privado", "02_bocas.sql"), bocas);
fs.writeFileSync(path.join(RAIZ, "privado", "03_historico.sql"), tipar(historico));
fs.writeFileSync(path.join(RAIZ, "privado", "04_capas.sql"), capas);
console.log("bocas:", base.bocas.length, "| mediciones:", S.mediciones.length, "| novedades:", S.novedades.length,
  "| evento:", ev.nombre, "→ cierra", new Date(fin).toLocaleString("es-AR", { timeZone: "America/Argentina/Mendoza", hour12: false }));
