// Arma la maqueta de un solo archivo: mete las reglas, los datos iniciales y los datos base dentro de src/maqueta.html.
// Uso: node herramientas/armar.mjs
// Salidas:
//   Niveles_BR_CMNE.html  → la página tal como se publica (sin <!doctype>: lo agrega el publicador)
//   previa/index.html     → copia completa para abrir desde el disco o servir en local
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const leer = (p) => fs.readFileSync(path.join(RAIZ, p), "utf8");

// Los datos no están en el repositorio (ver README): sin ellos no hay nada que armar.
for (const f of ["src/semilla.js", "datos/datos_base.json"]) {
  if (!fs.existsSync(path.join(RAIZ, f))) {
    console.error("Falta " + f + ". Los datos reales no se publican en el repositorio; ver README.md.");
    process.exit(1);
  }
}

let html = leer("src/maqueta.html");
const piezas = {
  "/*__LOGICA__*/": leer("src/logica.js"),
  "/*__SEMILLA__*/": leer("src/semilla.js"),
  "/*__DATOS__*/null": JSON.stringify(JSON.parse(leer("datos/datos_base.json"))),
};
for (const [marca, contenido] of Object.entries(piezas)) {
  if (html.split(marca).length !== 2) throw new Error("la marca " + marca + " tiene que aparecer exactamente una vez");
  if (contenido.includes("</script")) throw new Error("el contenido de " + marca + " no puede incluir </script");
  html = html.replace(marca, () => contenido);
}
const salida = path.join(RAIZ, "Niveles_BR_CMNE.html");
fs.writeFileSync(salida, html);

const completa = [
  "<!doctype html>",
  '<html lang="es">',
  "<head>",
  '<meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">',
  "<style>[hidden]{display:none!important}img{max-width:100%}</style>",
  "</head>",
  "<body>",
  html,
  "</body>",
  "</html>",
  "",
].join("\n");
fs.mkdirSync(path.join(RAIZ, "previa"), { recursive: true });
fs.writeFileSync(path.join(RAIZ, "previa", "index.html"), completa);

// Control mínimo: que el script resultante sea JavaScript válido.
const js = html.slice(html.indexOf("<script>") + 8, html.lastIndexOf("</script>"));
new Function(js);
console.log("armado", salida, fs.statSync(salida).size, "bytes · script válido");
