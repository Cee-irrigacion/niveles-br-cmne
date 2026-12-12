// Recolector de las alertas de tormenta y viento de AEMSA (aemsa.com.ar/alertas-de-tormenta-y-viento).
// La página muestra los últimos 7 días, un bloque por día: fecha, a veces niveles («Tormentas: Moderado») y
// departamentos afectados, y el texto del meteorólogo con la hora de emisión y, si hay, «Alerta Amarilla/Naranja/Roja
// por … en …». Se guarda cada día tal como está (base/11_alertas_aemsa.sql); la app decide si toca la colectora.
// Lo corre GitHub Actions una vez por hora (.github/workflows/pronostico.yml), sólo con AEMSA_AUTORIZADO = si.
//
// Uso:  CLAVE=<clave de sensor> node herramientas/alertas_aemsa.mjs
//       BASE=http://127.0.0.1:8766 CLAVE=... node herramientas/alertas_aemsa.mjs   (servidor de prueba)
//       node herramientas/alertas_aemsa.mjs --archivo pagina.html   (sólo muestra lo que lee, no guarda)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const PAGINA = "https://aemsa.com.ar/alertas-de-tormenta-y-viento";
const NIVELES = ["amarilla", "naranja", "roja"];

const limpiar = (s) => String(s)
  .replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, " ")
  .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#0?39;/g, "'")
  .replace(/&aacute;/g, "á").replace(/&eacute;/g, "é").replace(/&iacute;/g, "í").replace(/&oacute;/g, "ó").replace(/&uacute;/g, "ú").replace(/&ntilde;/g, "ñ")
  .replace(/\s+/g, " ").trim();

// HTML de la página → [{fecha "AAAA-MM-DD", nivel, tormentas, vientos, areas [], texto}], del más nuevo al más viejo.
export function leerPagina(html) {
  const bloques = String(html).split(/<div class="row p-3 my-4 border rounded">/).slice(1);
  const dias = [];
  for (const b of bloques) {
    const f = b.match(/(?:Lunes|Martes|Mi[eé]rcoles|Jueves|Viernes|S[aá]bado|Domingo)\s+(\d{1,2})-(\d{1,2})-(\d{2,4})/i);
    if (!f) continue;
    const anio = f[3].length === 2 ? "20" + f[3] : f[3];
    const fecha = anio + "-" + f[2].padStart(2, "0") + "-" + f[1].padStart(2, "0");
    const grav = {};
    for (const g of b.matchAll(/class="alerta-gravedad[^"]*"[^>]*>\s*([^:<]+):\s*([^<]+)</g)) grav[limpiar(g[1]).toLowerCase()] = limpiar(g[2]);
    const areas = [...b.matchAll(/<li[^>]*>([^<]+)<\/li>/g)].map((m) => limpiar(m[1])).filter(Boolean);
    const sit = [...b.matchAll(/<div class="alerta-situacion[^"]*">([\s\S]*?)<\/div>/g)].map((m) =>
      [...m[1].matchAll(/<p[^>]*>([\s\S]*?)<\/p>/g)].map((p) => limpiar(p[1])).filter(Boolean).join(" ") || limpiar(m[1]));
    const texto = sit.join(" ").slice(0, 4000);
    if (!texto) continue;
    let nivel = null;
    for (const m of texto.matchAll(/alerta\s+(amarilla|naranja|roja)/gi)) {
      const n = m[1].toLowerCase();
      if (!nivel || NIVELES.indexOf(n) > NIVELES.indexOf(nivel)) nivel = n;
    }
    dias.push({ fecha, nivel, tormentas: grav.tormentas || null, vientos: grav.vientos || null, areas, texto });
  }
  return dias;
}

async function principal() {
  const i = process.argv.indexOf("--archivo");
  const html = i > 0 ? fs.readFileSync(process.argv[i + 1], "utf8")
    : await (async () => {
      const r = await fetch(PAGINA, { headers: { "User-Agent": "niveles-br-cmne (DGI Mendoza)" }, signal: AbortSignal.timeout(30000) });
      if (!r.ok) throw new Error("AEMSA respondió " + r.status);
      return r.text();
    })();
  const dias = leerPagina(html);
  if (!dias.length) throw new Error("No se encontró ningún día en la página de alertas: puede haber cambiado su diseño.");
  dias.forEach((d) => console.log(d.fecha + " · " + (d.nivel ? "alerta " + d.nivel : "sin alerta") + (d.areas.length ? " · " + d.areas.length + " deptos." : "") + " · " + d.texto.slice(0, 90)));
  if (i > 0) return;
  if (!process.env.CLAVE) { console.log("::notice::Falta la clave de sensor. No se guarda nada."); return; }
  const conexion = JSON.parse(fs.readFileSync(path.join(RAIZ, "conexion.json"), "utf8"));
  const base = (process.env.BASE || conexion.url).replace(/\/+$/, "");
  const publica = process.env.BASE ? "prueba-local" : conexion.clavePublica;
  const g = await fetch(base + "/rest/v1/rpc/app_cargar_alertas_aemsa", {
    method: "POST", headers: { apikey: publica, "Content-Type": "application/json" },
    body: JSON.stringify({ p_clave: process.env.CLAVE, p_dias: dias }), signal: AbortSignal.timeout(30000),
  });
  const txt = await g.text();
  if (g.status === 404 || /PGRST202|42883/.test(txt)) { console.log("::warning::La base todavía no tiene esta parte: falta correr base/11_alertas_aemsa.sql en Supabase."); return; }
  console.log("Base: HTTP " + g.status + " · " + txt.slice(0, 200));
  if (!g.ok) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  principal().catch((e) => { console.error(e.message); process.exitCode = 1; });
}
