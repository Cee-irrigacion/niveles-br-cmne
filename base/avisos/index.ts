// Función «avisar» de Supabase (Edge Function). Manda las notificaciones al celular que la base dejó en la cola
// (base/09_avisos.sql). Se pega entera en Supabase → Edge Functions → nueva función «avisar» (ver LEEME.md).
//
// - La llama la base cada vez que entra una ronda o una novedad. No recibe datos de afuera: lee la cola de la base,
//   así que aunque alguien la llame desde internet, sólo manda lo que la base ya decidió mandar.
// - GET ?publica=1 devuelve la clave pública de las notificaciones (la app la necesita para anotar el celular).
// - Necesita dos secretos en Supabase → Edge Functions → Secrets: VAPID_PUBLICA y VAPID_PRIVADA
//   (se generan con «node herramientas/claves_avisos.mjs»; la privada no se comparte con nadie).
import webpush from "npm:web-push@3.6.7";
import postgres from "npm:postgres@3.4.5";

const PUBLICA = Deno.env.get("VAPID_PUBLICA") ?? "";
const PRIVADA = Deno.env.get("VAPID_PRIVADA") ?? "";
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "GET, POST, OPTIONS" };
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...CORS, "Content-Type": "application/json" } });

if (PUBLICA && PRIVADA) webpush.setVapidDetails("https://cee-irrigacion.github.io/niveles-br-cmne/", PUBLICA, PRIVADA);
const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 1 });

type Destino = { id: number; endpoint: string; p256dh: string; auth: string };
type Aviso = { id: number; nivel: string; titulo: string; texto: string; urgente: boolean; destinos: Destino[] };

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  const url = new URL(req.url);
  if (req.method === "GET") return json({ publica: PUBLICA || null });
  if (!PUBLICA || !PRIVADA) return json({ error: "Faltan los secretos VAPID_PUBLICA y VAPID_PRIVADA." }, 500);

  let total = 0;
  // Hasta 5 vueltas por llamada: si mientras se mandaba entró otro aviso, también sale.
  for (let vuelta = 0; vuelta < 5; vuelta++) {
    const [{ avisos_tomar: lista }] = await sql`select avisos_tomar()`;
    const avisos = (lista ?? []) as Aviso[];
    if (!avisos.length) break;
    for (const a of avisos) {
      const cuerpo = JSON.stringify({ id: a.id, nivel: a.nivel, titulo: a.titulo, texto: a.texto, urgente: a.urgente });
      let enviados = 0, fallidos = 0;
      const bajas: number[] = [];
      let ultimoError: string | null = null;
      await Promise.all(a.destinos.map(async (d) => {
        try {
          await webpush.sendNotification({ endpoint: d.endpoint, keys: { p256dh: d.p256dh, auth: d.auth } }, cuerpo,
            { TTL: a.urgente ? 6 * 3600 : 3600, urgency: a.urgente ? "high" : "normal" });
          enviados++;
        } catch (e) {
          fallidos++;
          const st = (e as { statusCode?: number }).statusCode;
          ultimoError = "HTTP " + (st ?? "?") + ": " + String((e as Error).message).slice(0, 200);
          if (st === 404 || st === 410) bajas.push(d.id);   // el celular ya no existe o borró el permiso
        }
      }));
      await sql`select avisos_resultado(${a.id}, ${enviados}, ${fallidos}, ${bajas}::bigint[], ${ultimoError})`;
      total += enviados;
    }
  }
  return json({ enviados: total, ruta: url.pathname });
});
