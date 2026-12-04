// Pasa mensajes copiados del grupo de WhatsApp a un SQL para el SQL Editor de Supabase.
// Sirve para cargar rondas viejas (la app no acepta cargas de más de 7 días) o cargas hechas por DIRCAS sin clave.
// Lee los mensajes con la misma función que la app (Logica.leerMensajes) y arma un evento cerrado con todo adentro.
// No guarda nombres de personas: todo queda como «AySAM · grupo de WhatsApp».
// Se puede correr dos veces sin duplicar (identificadores fijos y control de boca + minuto).
//
// Uso: node herramientas/mensajes_sql.mjs <mensajes.txt> <salida.sql> --evento "Nombre" [--fin "2026-12-02 22:30"]
//   --fin: hora de Mendoza en que cierra el evento. Si no se da, una hora después del último registro (SUPUESTO,
//          el mismo criterio que la carga del 30/11 y 01/12).
import fs from "node:fs";
import crypto from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const L = require("../src/logica.js");

const args = process.argv.slice(2);
const opc = (k) => { const i = args.indexOf(k); return i >= 0 ? args.splice(i, 2)[1] : null; };
const nombre = opc("--evento"), finTxt = opc("--fin");
const [entrada, salida] = args;
if (!entrada || !salida || !nombre) {
  console.error('Uso: node herramientas/mensajes_sql.mjs <mensajes.txt> <salida.sql> --evento "Nombre" [--fin "AAAA-MM-DD HH:MM"]');
  process.exit(1);
}

const r = L.leerMensajes(fs.readFileSync(entrada, "utf8"));
if (r.problemas.length) { console.error("No se pudo leer todo:\n- " + r.problemas.join("\n- ")); process.exit(1); }
if (!r.rondas.length && !r.avisos.length) { console.error("No encontré rondas ni avisos."); process.exit(1); }

const POR = "AySAM · grupo de WhatsApp";
const txt = (v) => (v == null ? "null" : "'" + String(v).replace(/'/g, "''") + "'");
const hora = (ms) => "'" + new Date(ms).toISOString() + "'::timestamptz";
const uuid = (s) => {
  const h = crypto.createHash("sha1").update("niveles-br-cmne:" + s).digest("hex");
  return `'${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}'::uuid`;
};
const fMza = (ms) => new Date(ms).toLocaleString("es-AR", { timeZone: "America/Argentina/Mendoza", hour12: false, dateStyle: "short", timeStyle: "short" });

const med = [];
r.rondas.forEach((x) => {
  const t = L.mendozaMs(x.p);
  x.items.forEach((it) => med.push({ t, br: it.br, d: it.d, des: it.des }));
});
// Mismo corte que la app: la base guarda hasta 500 letras por novedad; un texto largo se parte en oraciones.
const nov = [];
r.avisos.forEach((x) => {
  const t = L.mendozaMs(x.p), trozos = [];
  x.txt.split(/(?<=[.!?])\s+/).forEach((o) => {
    const u = trozos.length - 1;
    if (u >= 0 && trozos[u].length + 1 + o.length <= 440) trozos[u] += " " + o;
    else for (let i = 0; i < o.length; i += 440) trozos.push(o.slice(i, i + 440));
  });
  trozos.forEach((tz, i) => nov.push({ t, i, txt: "AySAM (grupo de WhatsApp)" + (trozos.length > 1 ? " (" + (i + 1) + "/" + trozos.length + ")" : "") + ": " + tz }));
});
med.sort((a, b) => a.t - b.t || a.br - b.br);
nov.sort((a, b) => a.t - b.t || a.i - b.i);

const todos = med.map((m) => m.t).concat(nov.map((n) => n.t));
const inicio = Math.min(...todos), ultimo = Math.max(...todos);
let fin = ultimo + 3600000, finSupuesto = true;
if (finTxt) {
  const m = finTxt.match(/^(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d)$/);
  if (!m) { console.error("--fin va como AAAA-MM-DD HH:MM (hora de Mendoza)."); process.exit(1); }
  fin = L.mendozaMs({ anio: +m[1], mes: +m[2], dia: +m[3], hora: +m[4], min: +m[5] }); finSupuesto = false;
}
if (fin < ultimo) { console.error("El cierre queda antes del último registro."); process.exit(1); }

const sql = [
  "-- " + nombre + ": rondas y avisos copiados del grupo de WhatsApp de AySAM.",
  "-- Generado el " + new Date().toISOString().slice(0, 10) + " con herramientas/mensajes_sql.mjs. No editar a mano.",
  "-- " + med.length + " mediciones y " + nov.length + " avisos, del " + fMza(inicio) + " al " + fMza(ultimo) + ".",
  "-- El evento cierra el " + fMza(fin) + (finSupuesto ? " (SUPUESTO: una hora después del último registro)." : "."),
  "-- Se puede correr de nuevo: no duplica. Si ya hay una medición de esa boca en ese minuto, no la vuelve a cargar.",
  "do $$",
  "declare ev integer;",
  "begin",
  "  select id into ev from eventos where nombre = " + txt(nombre) + ";",
  "  if ev is null then",
  "    if exists (select 1 from eventos where fin is null and inicio <= " + hora(fin) + ") then",
  "      raise exception 'Hay un evento abierto que se superpone con este. Cerralo primero con cerrar_evento(...)';",
  "    end if;",
  "    insert into eventos (nombre, inicio, fin, descripcion)",
  "    values (" + txt(nombre) + ", " + hora(inicio) + ", " + hora(fin) + ", 'Cargado por DIRCAS desde los mensajes del grupo de WhatsApp.')",
  "    returning id into ev;",
  "  end if;",
  "",
  "  insert into mediciones (cliente_id, br, medido_en, distancia_m, desbordando, origen, cargado_por, evento_id)",
  "  select v.cliente_id, v.br, v.medido_en, v.distancia_m, v.desbordando, 'historico', " + txt(POR) + ", ev from (values",
  med.map((m) => "    (" + [uuid("msg:m:" + m.br + ":" + m.t), m.br, hora(m.t), m.d, m.des].join(", ") + ")").join(",\n"),
  "  ) as v (cliente_id, br, medido_en, distancia_m, desbordando)",
  "  where not exists (select 1 from mediciones x where x.br = v.br and not x.anulada",
  "                      and date_trunc('minute', x.medido_en) = date_trunc('minute', v.medido_en))",
  "  on conflict (cliente_id) do nothing;",
  "",
  nov.length ? [
    "  insert into novedades (cliente_id, tipo, ocurrido_en, texto, origen, cargado_por, evento_id)",
    "  select v.cliente_id, 'aviso', v.ocurrido_en, v.texto, 'historico', " + txt(POR) + ", ev from (values",
    nov.map((n) => "    (" + [uuid("msg:n:" + n.t + ":" + n.i + ":" + n.txt.slice(0, 60)), hora(n.t), txt(n.txt)].join(", ") + ")").join(",\n"),
    "  ) as v (cliente_id, ocurrido_en, texto)",
    "  on conflict (cliente_id) do nothing;",
  ].join("\n") : "",
  "end $$;",
  "",
  "select e.nombre, e.inicio, e.fin,",
  "       (select count(*) from mediciones m where m.evento_id = e.id and not m.anulada) as mediciones,",
  "       (select count(*) from novedades  n where n.evento_id = e.id and not n.anulada) as avisos",
  "  from eventos e where e.nombre = " + txt(nombre) + ";",
  "",
].join("\n");

fs.writeFileSync(salida, sql);
console.log(nombre + ": " + med.length + " mediciones, " + nov.length + " avisos, " + fMza(inicio) + " → cierra " + fMza(fin) + (finSupuesto ? " (supuesto)" : ""));
