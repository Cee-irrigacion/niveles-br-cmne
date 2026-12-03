// Arma las páginas a partir de src/maqueta.html, que sirve para los dos modos.
// Uso: node herramientas/armar.mjs
// Salidas:
//   docs/index.html       → la app real (lo que publica GitHub Pages): lee y escribe en la base (conexion.json). No lleva datos.
//   previa/app.html       → la app real apuntando al servidor de prueba local (herramientas/servidor_prueba.mjs)
//   Niveles_BR_CMNE.html  → la maqueta con los datos del 30/11 y 01/12 (para el artifact; sin <!doctype>)
//   previa/index.html     → la maqueta completa, para abrir en local
// La maqueta sólo se arma si están los datos de trabajo (no están en el repositorio).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";

const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const leer = (p) => fs.readFileSync(path.join(RAIZ, p), "utf8");
const existe = (p) => fs.existsSync(path.join(RAIZ, p));
const PRUEBA_LOCAL = { url: "http://127.0.0.1:8766", clavePublica: "prueba-local" };

function armar(piezas) {
  let html = leer("src/maqueta.html");
  for (const [marca, contenido] of Object.entries(piezas)) {
    if (html.split(marca).length !== 2) throw new Error("la marca " + marca + " tiene que aparecer exactamente una vez");
    if (contenido.includes("</script")) throw new Error("el contenido de " + marca + " no puede incluir </script");
    html = html.replace(marca, () => contenido);
  }
  // Control mínimo: que el script resultante sea JavaScript válido.
  new Function(html.slice(html.indexOf("<script>") + 8, html.lastIndexOf("</script>")));
  return html;
}
const completa = (html, titulo, app) => [
  "<!doctype html>",
  '<html lang="es">',
  "<head>",
  '<meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">',
  // Claro y oscuro: la página los maneja con sus colores (Modern Web Guidance: dark-mode, browser-ui-theming).
  '<meta name="color-scheme" content="light dark">',
  '<meta name="theme-color" content="#0A2740" media="(prefers-color-scheme: light)">',
  '<meta name="theme-color" content="#071A2B" media="(prefers-color-scheme: dark)">',
  // La letra sigue el tamaño elegido en el celular (sin font-size fijo en :root; todo en rem).
  '<meta name="text-scale" content="scale">',
  '<meta name="robots" content="noindex">',
  "<title>" + titulo + "</title>",
  ...(app ? ['<link rel="manifest" href="manifest.webmanifest">', '<link rel="icon" href="icono.svg" type="image/svg+xml">', '<link rel="apple-touch-icon" href="apple-touch-icon.png">', '<meta name="apple-mobile-web-app-capable" content="yes">'] : []),
  "<style>[hidden]{display:none!important}img{max-width:100%}</style>",
  "</head>",
  "<body>",
  // El <title> y la marca para el artifact que trae maqueta.html van en <head>, no en el cuerpo.
  html.replace(/^<title>[^<]*<\/title>\n<meta name="claude:viewport-fit-sides"[^>]*>\n/, ""),
  "</body>",
  "</html>",
  "",
].join("\n");
const escribir = (p, txt) => { fs.mkdirSync(path.dirname(path.join(RAIZ, p)), { recursive: true }); fs.writeFileSync(path.join(RAIZ, p), txt); console.log("armado", p, Buffer.byteLength(txt), "bytes"); };

// --- App real ---
const real = (conexion) => armar({
  "/*__LOGICA__*/": leer("src/logica.js"),
  "/*__SEMILLA__*/": "",
  "/*__CONEXION_JS__*/": leer("src/conexion.js"),
  "/*__DATOS__*/null": "null",
  "/*__CONEXION__*/null": JSON.stringify(conexion),
});
const conexion = JSON.parse(leer("conexion.json"));
const quitarMaqueta = (h) => h.replace('<span class="maq" id="modo">Maqueta</span>', '<span class="maq" id="modo">Conectando…</span>');
// Página, service worker (para abrir sin señal), manifiesto (para instalarla) e íconos.
// Los PNG salen de src/icono.svg (192, 512, uno «maskable» con margen y el de iPhone, que no acepta SVG).
const PNGS = ["icono-192.png", "icono-512.png", "icono-maskable-512.png", "apple-touch-icon.png"];
function app(carpeta, pagina, conex, titulo) {
  const html = completa(quitarMaqueta(real(conex)), titulo, true);
  escribir(carpeta + "/" + (pagina === "./" ? "index.html" : pagina.slice(2)), html);
  const h = crypto.createHash("sha1").update(html).update(leer("src/sw.js")).update(leer("src/icono.svg"));
  for (const png of PNGS) h.update(fs.readFileSync(path.join(RAIZ, "src", png)));
  const huella = h.digest("hex").slice(0, 12);
  escribir(carpeta + "/sw.js", leer("src/sw.js").replace("\"__VERSION__\"", JSON.stringify(huella)).replace("\"__PAGINA__\"", JSON.stringify(pagina)));
  escribir(carpeta + "/icono.svg", leer("src/icono.svg"));
  for (const png of PNGS) { fs.copyFileSync(path.join(RAIZ, "src", png), path.join(RAIZ, carpeta, png)); console.log("copiado", carpeta + "/" + png); }
  escribir(carpeta + "/manifest.webmanifest", JSON.stringify({
    name: "Niveles en bocas de registro · CMNE", short_name: "Niveles BR", lang: "es",
    description: "Carga y visor de niveles en las bocas de registro de la Colectora Máxima Noreste.",
    id: "./", start_url: pagina, scope: "./", display: "standalone", orientation: "portrait",
    background_color: "#0A2740", theme_color: "#0A2740",
    icons: [
      { src: "icono.svg", sizes: "any", type: "image/svg+xml", purpose: "any" },
      { src: "icono-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "icono-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "icono-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  }, null, 2) + "\n");
}
app("docs", "./", conexion, "Niveles BR · CMNE");
app("previa", "./app.html", PRUEBA_LOCAL, "Niveles BR · prueba local");

// --- Maqueta (sólo con los datos de trabajo) ---
if (existe("src/semilla.js") && existe("datos/datos_base.json")) {
  const maqueta = armar({
    "/*__LOGICA__*/": leer("src/logica.js"),
    "/*__SEMILLA__*/": leer("src/semilla.js"),
    "/*__CONEXION_JS__*/": "",
    "/*__DATOS__*/null": JSON.stringify(JSON.parse(leer("datos/datos_base.json"))),
    "/*__CONEXION__*/null": "null",
  });
  escribir("Niveles_BR_CMNE.html", maqueta);
  escribir("previa/index.html", completa(maqueta, "Niveles BR · maqueta"));
} else {
  console.log("maqueta: no se arma (faltan src/semilla.js o datos/datos_base.json, que no están en el repositorio)");
}
