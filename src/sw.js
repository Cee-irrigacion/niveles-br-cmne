/* Service worker de la app de niveles en bocas de registro.
   Guarda la página en el celular para que abra aunque no haya señal.
   - La primera vez que se abre con conexión, se guarda todo lo necesario.
   - Después, cada vez que se abre: si hay red, trae la versión nueva (espera hasta 4 s);
     si no hay o tarda, usa la guardada.
   - Los datos NO pasan por acá: la base está en otro sitio (Supabase) y la app
     guarda su propia copia de los datos en el celular.
   armar.mjs reemplaza __VERSION__ por una huella de la página: cada publicación nueva
   instala una versión nueva del service worker y borra las copias viejas. */
const VERSION = "__VERSION__";
const CACHE = "niveles-br-" + VERSION;
const PAGINA = "__PAGINA__";   // "./" en el sitio publicado; "./app.html" en la prueba local
const ARCHIVOS = [PAGINA, "./manifest.webmanifest", "./icono.svg", "./icono-192.png", "./icono-512.png", "./icono-maskable-512.png", "./apple-touch-icon.png"];
const ESPERA_MS = 4000;

self.addEventListener("install", (ev) => {
  ev.waitUntil(caches.open(CACHE).then((c) => c.addAll(ARCHIVOS)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (ev) => {
  ev.waitUntil(
    caches.keys()
      .then((ks) => Promise.all(ks.filter((k) => k.startsWith("niveles-br-") && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (ev) => {
  const req = ev.request;
  const u = new URL(req.url);
  // Sólo lo propio y sólo lecturas: la base, las llamadas a otras direcciones y los envíos siguen de largo.
  if (req.method !== "GET" || u.origin !== self.location.origin || u.pathname.includes("/rest/") || u.pathname.includes("/_prueba/")) return;
  ev.respondWith(primeroLaRed(req));
});

/* Avisos al celular (base/09_avisos.sql y la función «avisar» de Supabase).
   Llega {titulo, texto, nivel, urgente}; se muestra siempre (los navegadores lo exigen) y al tocarla abre la app. */
self.addEventListener("push", (ev) => {
  let a = {};
  try { a = ev.data ? ev.data.json() : {}; } catch (e) { a = { texto: ev.data ? ev.data.text() : "" }; }
  const urgente = !!a.urgente;
  ev.waitUntil(self.registration.showNotification(a.titulo || "Niveles en bocas de registro", {
    body: a.texto || "Hay novedades en las bocas de registro.",
    icon: "./icono-192.png",
    badge: "./icono-192.png",
    tag: "niveles-br-" + (a.nivel || "aviso") + (a.nivel === "plan" || a.nivel === "prueba" ? "-" + (a.id || Date.now()) : ""),
    renotify: true,
    requireInteraction: urgente,
    vibrate: urgente ? [400, 150, 400, 150, 800] : [200],
    data: { url: PAGINA },
  }));
});

self.addEventListener("notificationclick", (ev) => {
  ev.notification.close();
  const destino = new URL((ev.notification.data && ev.notification.data.url) || PAGINA, self.registration.scope).href;
  ev.waitUntil((async () => {
    const abiertas = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const c of abiertas) {
      if (c.url.startsWith(self.registration.scope) && "focus" in c) return c.focus();
    }
    return self.clients.openWindow(destino);
  })());
});

async function primeroLaRed(req) {
  const cache = await caches.open(CACHE);
  // Se guarda por dirección, sin lo que va después de «?» o «#».
  const u = new URL(req.url), llave = u.origin + u.pathname;
  // «no-cache»: que el navegador pregunte siempre al sitio si hay algo nuevo (GitHub Pages deja copias por 10 min).
  // Se pide por la dirección y no con el pedido original: un pedido de navegación no acepta opciones nuevas.
  const deLaRed = fetch(req.url, { cache: "no-cache", credentials: "same-origin" }).then((r) => {
    if (r && r.ok) cache.put(llave, r.clone());
    return r;
  });
  deLaRed.catch(() => {}); // si gana la copia guardada, un error de red posterior no importa
  const guardada = await cache.match(llave);
  if (!guardada) return deLaRed;
  const espera = new Promise((res) => setTimeout(() => res(null), ESPERA_MS));
  try {
    const r = await Promise.race([deLaRed, espera]);
    return r && r.ok ? r : guardada;
  } catch (e) {
    return guardada;
  }
}
