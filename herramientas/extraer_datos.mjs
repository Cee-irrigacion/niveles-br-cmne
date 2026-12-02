// Extrae del proyecto Cloaca Máxima Digital (sólo lectura) lo que la app necesita:
// bocas BR 8–40 con coordenadas, calles de OpenStreetMap del área, Ramo 12 y puntos de los planes.
// Uso: node herramientas/extraer_datos.mjs <carpeta "app" de Cloaca Máxima Digital>
//      (o definir la variable de entorno CMD_APP con esa carpeta)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const CMD = process.argv[2] || process.env.CMD_APP;
if (!CMD) {
  console.error('Falta la carpeta "app" de Cloaca Máxima Digital: pasala como argumento o en la variable CMD_APP.');
  process.exit(1);
}
const SALIDA = path.join(AQUI, "..", "datos", "datos_base.json");

function cargar(archivo, global) {
  const window = {};
  new Function("window", fs.readFileSync(path.join(CMD, archivo), "utf8"))(window);
  if (!(global in window)) throw new Error(`${archivo} no define window.${global}`);
  return window[global];
}
const r5 = (x) => Math.round(x * 1e5) / 1e5;

const PC = cargar("plan_contingencias_rutas.js", "PLAN_CONT");
const CALLES = cargar("calles_osm.js", "CALLES");

// --- Bocas: la numeración BR es la de AySAM; el identificador oficial es el MSLINK ---
// Las referencias de calle de cada boca no están en el repositorio: se leen de privado/ubicaciones.json si existe.
const ARCH_UBIC = path.join(AQUI, "..", "privado", "ubicaciones.json");
const UBIC = fs.existsSync(ARCH_UBIC) ? JSON.parse(fs.readFileSync(ARCH_UBIC, "utf8")) : {};
const bocas = PC.br.map((b) => {
  const br = Number(String(b.n).replace(/\D/g, ""));
  const nv = b.nivel_critico_aysam || null;
  return {
    br,
    mslink: b.mslink ?? null,
    lon: r5(b.lon),
    lat: r5(b.lat),
    prog: nv ? nv.prog_m : Math.round(b.s_m),
    progFuente: nv ? "AySAM, nota EI-8095-2026" : "modelo CMD (distancia sobre la colectora)",
    prof: nv ? nv.prof_m : null,
    cota: nv ? nv.cota_terreno : null,
    crit: nv ? nv.nivel_m : null,
    plan: nv ? nv.plan : null,
    ubic: UBIC[br] || null,
    mon: !!nv,
  };
});
const mon = bocas.filter((b) => b.mon);
if (mon.length !== 4) throw new Error(`se esperaban 4 bocas con nivel crítico y hay ${mon.length}`);

// --- Calles principales (OpenStreetMap) del área que cubre el mapa amplio ---
const CAJA = [-68.75, -32.91, -68.625, -32.822]; // lonMin, latMin, lonMax, latMax
const dentro = (p) => p[0] >= CAJA[0] && p[0] <= CAJA[2] && p[1] >= CAJA[1] && p[1] <= CAJA[3];
const calles = CALLES.filter((c) => c[2].some(dentro)).map((c) => ({
  k: c[0],
  n: c[1] || "",
  c: c[2].map((p) => [r5(p[0]), r5(p[1])]),
}));

// --- Planes: sólo lo necesario para ubicar ---
const A = PC.planes.A, B = PC.planes.B;
const punto = (id) => {
  const p = PC.puntos.find((x) => x.id === id);
  if (!p) throw new Error("falta el punto " + id);
  return { lon: r5(p.lon), lat: r5(p.lat) };
};
const planes = {
  A: {
    nombre: "Plan A · al predio Oltra por el Ramo 12",
    qMax: A.q_max,
    ruta: A.ruta.map((p) => [r5(p[0]), r5(p[1])]),
    rutaKm: A.ruta_km,
    toma: punto("A-bomba"),
    oltra: punto("A-oltra"),
    ramo12: (A.ramo12_ref || []).map((l) => l.map((p) => [r5(p[0]), r5(p[1])])),
  },
  B: {
    nombre: "Plan B · motobomba al Canal Pescara (calle Buena Nueva)",
    qMin: B.q_min,
    qMax: B.q_max,
    motobomba: punto("B-cuenco"),
    curvaRpm: B.motobomba ? B.motobomba.curva : null,
  },
};

const salida = {
  meta: {
    generado: new Date().toISOString().slice(0, 10),
    fuente_bocas: "Cloaca Máxima Digital, plan_contingencias_rutas.js (" + PC.meta.generado + "); niveles críticos: AySAM, nota EI-8095-2026",
    fuente_calles: "© OpenStreetMap (calles principales)",
  },
  bocas,
  calles,
  planes,
};
fs.mkdirSync(path.dirname(SALIDA), { recursive: true });
fs.writeFileSync(SALIDA, JSON.stringify(salida));
console.log("bocas:", bocas.length, "| monitoreadas:", mon.map((b) => "BR" + b.br).join(", "));
console.log("calles:", calles.length, "| ramo 12:", planes.A.ramo12.length, "partes");
console.log("escrito", SALIDA, fs.statSync(SALIDA).size, "bytes");
