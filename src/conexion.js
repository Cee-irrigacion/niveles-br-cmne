/* Conexión con la base (Supabase) para la app de niveles en bocas de registro.
   - Llama sólo a las funciones app_* de la base, siempre con la clave de acceso.
   - Recuerda en el celular la clave, el nombre y la última copia de los datos,
     para poder mostrar algo aunque no haya señal.
   - Las cargas pasan por una COLA: se guardan primero en el celular y se envían
     cuando hay conexión. Cada medición lleva un identificador propio, así que
     reenviar no duplica.
   Sirve igual en el navegador y en las pruebas (node): todo lo externo
   (fetch, almacenamiento, reloj) se pasa al crear la conexión. */
(function (raiz) {
  "use strict";

  function crear(opc) {
    const URL_BASE = String(opc.url).replace(/\/+$/, "").replace(/\/rest\/v1$/, "");
    const A = opc.almacen, P = opc.prefijo || "niveles_br_cmne_v2_";
    const pedir = opc.fetch, ahora = opc.ahora || (() => Date.now());
    const ESPERA_MS = opc.esperaMs || 20000;
    const ESPERA_FOTO_MS = opc.esperaFotoMs || 120000;

    const leer = (k, def) => { try { const v = A.getItem(P + k); return v == null ? def : JSON.parse(v); } catch (e) { return def; } };
    // Devuelve false si no se pudo guardar (memoria del navegador llena o bloqueada).
    const escribir = (k, v) => { try { if (v == null) A.removeItem(P + k); else A.setItem(P + k, JSON.stringify(v)); return true; } catch (e) { return false; } };

    /* ---------- Llamada a la base ---------- */
    // Error con tres sabores: .red (no hubo respuesta: se reintenta), .clave (clave inválida) o rechazo del servidor.
    // esperaMs: cuánto se espera la respuesta (las fotos, con poca señal, necesitan más que el resto).
    async function rpc(fn, args, esperaMs) {
      let r, texto;
      const ctl = typeof AbortController === "function" ? new AbortController() : null;
      const reloj = ctl ? setTimeout(() => ctl.abort(), esperaMs || ESPERA_MS) : null;
      try {
        r = await pedir(URL_BASE + "/rest/v1/rpc/" + fn, {
          method: "POST",
          headers: { apikey: opc.clavePublica, "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify(args || {}),
          signal: ctl ? ctl.signal : undefined,
        });
        texto = await r.text();
      } catch (e) {
        const err = new Error("Sin conexión con la base.");
        err.red = true;
        throw err;
      } finally {
        if (reloj) clearTimeout(reloj);
      }
      let cuerpo = null;
      try { cuerpo = texto ? JSON.parse(texto) : null; } catch (e) { cuerpo = null; }
      if (r.ok) return cuerpo;
      const err = new Error((cuerpo && cuerpo.message) || "La base respondió con error " + r.status + ".");
      err.status = r.status;
      err.codigo = cuerpo && cuerpo.code;
      err.red = r.status >= 500 || r.status === 408 || r.status === 429;
      err.clave = err.codigo === "28000";
      throw err;
    }

    /* ---------- Sesión: clave de acceso y nombre ---------- */
    const sesion = () => leer("sesion", null);
    async function entrar(clave, nombre) {
      // Sólo letras y números: así no molestan comillas, espacios ni el guion largo que pone el teclado del celular.
      const c = limpiarClave(clave);
      const r = await rpc("app_entrar", { p_clave: c });
      const s = { clave: c, tipo: r.tipo, etiqueta: r.etiqueta, nombre: String(nombre || "").trim() };
      escribir("sesion", s);
      return s;
    }
    function ponerNombre(nombre) {
      const s = sesion(); if (!s) return;
      s.nombre = String(nombre || "").trim(); escribir("sesion", s);
    }
    function salir() {
      escribir("sesion", null); escribir("datos", null); escribir("capas", null); escribir("modelo", null);
      // La cola NO se borra: si quedaron cargas sin enviar, se mandan al volver a entrar.
    }

    /* ---------- Datos y capas, con copia en el celular ---------- */
    const copia = () => ({ datos: leer("datos", null), capas: leer("capas", null), modelo: leer("modelo", null) });
    // Devuelve { datos, capas, enLinea, error }. Sin señal devuelve la última copia.
    async function actualizar() {
      const s = sesion();
      if (!s) { const e = new Error("Falta la clave."); e.clave = true; throw e; }
      const cp = copia();
      try {
        const capas = await rpc("app_capas", { p_clave: s.clave, p_version: cp.capas ? cp.capas.version : null });
        if (capas && (capas.calles || capas.planes || !cp.capas)) escribir("capas", capas);
        const datos = await rpc("app_datos", { p_clave: s.clave });
        // Fotos y ubicaciones: si la base todavía no tiene esa parte (03_fotos.sql), la app anda igual sin ellas.
        try { datos.extras = await rpc("app_fotos", { p_clave: s.clave }); }
        catch (e) { if (e.red) throw e; datos.extras = null; }
        // Lluvia de AEMSA (base/04_lluvia.sql): igual, opcional.
        // Siempre las últimas 24 h (César, 10/12/2026: antes, desde el inicio del evento). Sirve también para el tablero
        // (últimas 3 h y «llueve ahora»): una sola consulta.
        const h = ahora();
        try { datos.lluvia = await rpc("app_lluvia", { p_clave: s.clave, p_desde: new Date(h - 25 * 3600000).toISOString(), p_hasta: new Date(h).toISOString() }); }
        catch (e) { if (e.red) throw e; datos.lluvia = null; }
        datos.lluviaAhora = datos.lluvia;
        // Alertas de tormenta y viento de AEMSA (base/11_alertas_aemsa.sql): opcional.
        try { datos.alertas = await rpc("app_alertas_aemsa", { p_clave: s.clave }); }
        catch (e) { if (e.red) throw e; datos.alertas = null; }
        // Pronóstico de lluvia de Open-Meteo (base/05_pronostico.sql): opcional.
        try { datos.pronostico = await rpc("app_pronostico", { p_clave: s.clave }); }
        catch (e) { if (e.red) throw e; datos.pronostico = null; }
        // Pronóstico oficial de Contingencias Climáticas (base/07_contingencias.sql): opcional.
        try { datos.oficial = await rpc("app_pronostico_oficial", { p_clave: s.clave }); }
        catch (e) { if (e.red) throw e; datos.oficial = null; }
        // Modelo lluvia → bocas (base/06_modelo.sql): opcional. La tabla y los miembros pesan unos cientos de kB:
        // se guardan aparte y sólo se vuelven a bajar cuando cambian.
        try {
          const cm = leer("modelo", null);
          const m = await rpc("app_modelo", { p_clave: s.clave, p_version: cm ? cm.version : null,
            p_corrida: cm && cm.corrida ? new Date(cm.corrida).toISOString() : null });
          if (m) {
            const nuevo = { version: m.version, nota: m.nota || null, tabla: m.tabla || (cm && cm.version === m.version ? cm.tabla : null),
              corrida: m.corrida, miembros: m.miembros || (cm && cm.corrida === m.corrida ? cm.miembros : null) };
            escribir("modelo", nuevo);
          } else escribir("modelo", null);
        } catch (e) { if (e.red) throw e; }
        datos.recibido = ahora();
        escribir("datos", datos);
        return { datos, capas: leer("capas", null), modelo: leer("modelo", null), enLinea: true, error: null };
      } catch (e) {
        if (!e.red) throw e;
        return { datos: cp.datos, capas: cp.capas, modelo: cp.modelo, enLinea: false, error: e };
      }
    }

    /* ---------- Cola de envíos ---------- */
    const cola = () => leer("cola", []);
    const guardarCola = (c) => escribir("cola", c);
    const FN = { ronda: "app_cargar_ronda", novedad: "app_cargar_novedad", novedad_foto: "app_cargar_novedad_foto", anular: "app_anular", foto: "app_cargar_foto" };
    let nro = 0;

    // item: { tipo: "ronda" | "novedad" | "novedad_foto" | "anular" | "foto", args: {...sin p_clave...}, ...lo que la app quiera recordar }
    // Si no hay lugar en el celular para guardarlo, corta con un error marcado .lleno (no se pierde en silencio).
    function encolar(item) {
      const c = cola();
      const it = Object.assign({}, item, { idCola: ahora().toString(36) + "-" + (++nro).toString(36) + "-" + Math.random().toString(36).slice(2, 7), estado: "pendiente", creado: ahora(), intentos: 0, error: null });
      c.push(it);
      if (!guardarCola(c)) {
        const e = new Error("No hay lugar en la memoria del celular para guardar esto hasta que vuelva la señal.");
        e.lleno = true;
        throw e;
      }
      return it.idCola;
    }
    function quitar(idCola) { guardarCola(cola().filter((x) => x.idCola !== idCola)); }

    let enCurso = null;
    // Manda lo pendiente, en orden. Devuelve { enviados, pendientes, rechazados, red, clave }.
    function enviar() {
      if (enCurso) return enCurso;
      enCurso = (async () => {
        const res = { enviados: 0, pendientes: 0, rechazados: 0, red: false, clave: false };
        const s = sesion();
        for (const it of cola()) {
          if (it.estado !== "pendiente") { res.rechazados++; continue; }
          if (!s || res.red || res.clave) { res.pendientes++; continue; }
          try {
            // Una foto pesa unos 200 KB: con la señal de la colectora puede tardar más de 20 s (08/12/2026). Se le dan 2 min.
            const r = await rpc(FN[it.tipo], Object.assign({ p_clave: s.clave }, it.args), it.tipo === "foto" || it.tipo === "novedad_foto" ? ESPERA_FOTO_MS : undefined);
            guardarCola(cola().filter((x) => x.idCola !== it.idCola));
            res.enviados++;
            if (opc.alEnviar) opc.alEnviar(it, r);
          } catch (e) {
            const c = cola(), x = c.find((y) => y.idCola === it.idCola);
            if (x) {
              x.intentos++; x.error = e.message;
              if (e.red) res.red = true;
              else if (e.clave) res.clave = true;
              else { x.estado = "rechazado"; res.rechazados++; }
              guardarCola(c);
            }
            if (e.red || e.clave) res.pendientes++;
          }
        }
        return res;
      })();
      return enCurso.finally(() => { enCurso = null; });
    }

    return { rpc, sesion, entrar, ponerNombre, salir, copia, actualizar, cola, encolar, quitar, enviar };
  }

  // «k7mp–q2xr 9wta», con comillas o con guiones largos → «K7MPQ2XR9WTA».
  function limpiarClave(clave) { return String(clave || "").toUpperCase().replace(/[^A-Z0-9]/g, ""); }

  // Identificador único para cada carga (lo genera el celular).
  function uuid() {
    const c = raiz.crypto;
    if (c && typeof c.randomUUID === "function") return c.randomUUID();
    const b = new Uint8Array(16);
    if (c && c.getRandomValues) c.getRandomValues(b); else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
    b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
    const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
    return h.slice(0, 8) + "-" + h.slice(8, 12) + "-" + h.slice(12, 16) + "-" + h.slice(16, 20) + "-" + h.slice(20);
  }

  const api = { crear, uuid, limpiarClave };
  if (typeof module === "object" && module.exports) module.exports = api;
  else raiz.Conexion = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
