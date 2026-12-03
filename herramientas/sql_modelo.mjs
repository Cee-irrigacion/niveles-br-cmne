// Escribe privado/06b_modelo_datos.sql con la tabla de respuesta del modelo lluvia → bocas
// (privado/modelo/respuesta.json, que arma modelo/respuesta.py). Ese archivo NO va al repositorio:
// tiene resultados de la geometría de AySAM. Se corre en el SQL Editor de Supabase después de base/06_modelo.sql.
//   node herramientas/sql_modelo.mjs ["nota"]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const t = JSON.parse(fs.readFileSync(path.join(RAIZ, "privado", "modelo", "respuesta.json"), "utf8"));
for (const k of ["version", "seco", "resp", "horas", "laminas", "paso_min"]) if (!t[k]) throw new Error("A la tabla le falta «" + k + "»");
const json = JSON.stringify(t);
if (json.includes("$tabla$")) throw new Error("La tabla no puede contener $tabla$");
const nota = (process.argv[2] || "Fase 1, sin calibrar").replace(/'/g, "''");
const sql = `-- Tabla de respuesta del modelo lluvia → bocas, versión ${t.version}. PRIVADO: no subir al repositorio.
-- Correr en el SQL Editor de Supabase después de base/06_modelo.sql. Agrega una versión nueva
-- (la app usa siempre la última); las anteriores quedan para comparar.
insert into modelo_respuesta (version, nota, tabla)
values ('${t.version.replace(/'/g, "''")}', '${nota}', $tabla$${json}$tabla$::jsonb);
select version, creado, octet_length(tabla::text) as bytes from modelo_respuesta order by creado desc limit 3;
`;
const destino = path.join(RAIZ, "privado", "06b_modelo_datos.sql");
fs.writeFileSync(destino, sql);
console.log("escrito", destino, Math.round(sql.length / 1024), "kB");
