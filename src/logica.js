/* Reglas de cálculo de la app de niveles en bocas de registro (CMNE).
   Funciones puras: sirven igual en el navegador y en las pruebas (node).

   Convención de AySAM, confirmada con las fotos del 01/12/2026:
   el «nivel líquido» es la DISTANCIA DE LA TAPA AL AGUA, en metros.
   Cuanto más chico el número, más alta está el agua. */
(function (raiz) {
  "use strict";

  /* Todo lo configurable está acá. Los cortes marcados SUPUESTO hay que validarlos con DIRCAS y AySAM. */
  const CONFIG = {
    ATENCION_M: 0.30,          // SUPUESTO: «atención» cuando faltan 30 cm o menos para el crítico
    VIEJO_H_EVENTO: 2,         // SUPUESTO: con un evento abierto, un dato de más de 2 h es «viejo»
    VIEJO_H_NORMAL: 8,         // sin evento, de más de 8 h (DIRCAS, 02/12/2026: la tormenta del 01/12 fueron 4 h de bombeo)
    FIN_PLAN_MIN: 60,          // el bombeo se corta 1 h después de que el nivel se recupera (DIRCAS, 02/12/2026)
    VEL_INTERVALO_MAX_MIN: 120,// la velocidad sólo se calcula entre mediciones separadas hasta 2 h
    ESTABLE_CM_MIN: 0.05,      // por debajo de esto se informa «estable»
    SALTO_AVISO_M: 1.0,        // aviso si cambia más de 1 m respecto de la anterior (hasta 3 h antes)
    SALTO_VENTANA_MIN: 180,
    VISTA_ESQUEMA_M: 2.5,      // metros bajo la tapa que muestra el esquema
    // Pronóstico de lluvia (Open-Meteo) sobre el Gran Mendoza, próximas 48 h.
    // SUPUESTO (03/12/2026): cortes iniciales, a calibrar comparando cada pronóstico guardado con los niveles.
    // El modelo tiene celdas de ~10 km y no ve bien las tormentas puntuales: puede haber evento sin aviso.
    LLUVIA_POSIBLE: { mm6: 5, mm24: 10 },   // «Lluvia posible»: 5 mm en 6 h o 10 mm en 24 h
    LLUVIA_FUERTE: { mm6: 15, mm24: 25 },   // «Lluvia fuerte»: 15 mm en 6 h o 25 mm en 24 h
    PRONOSTICO_H: 48,                       // horas hacia adelante que se miran
    PRONOSTICO_VIEJO_H: 6,                  // un pronóstico de hace más de 6 h no se usa para avisar
    // SUPUESTO: horas que tarda en llegar a las bocas lo que llueve en un punto lejano (el resto llega en menos de 3 h).
    // Luján entra por la cabecera después de ~24 km de colectores: ~8 h con el caudal de tiempo seco, menos en tormenta.
    DEMORA_PUNTO_H: { "Luján y Chacras": [4, 9] },
  };

  /* "0,85" · "0.85" · " 0,85 m" → 0.85 · vacío → null · cualquier otra cosa → NaN */
  function parseNumero(s) {
    if (s == null) return null;
    s = String(s).trim().toLowerCase().replace(/\s*(m|mts?|metros?)\.?$/, "").trim();
    if (s === "") return null;
    if (!/^-?(\d+([.,]\d*)?|[.,]\d+)$/.test(s)) return NaN;
    return Number(s.replace(",", "."));
  }

  function fmtM(x, dec) {
    if (x == null || !isFinite(x)) return "–";
    return x.toFixed(dec == null ? 2 : dec).replace(".", ",");
  }

  /* Margen hasta el nivel crítico, en centímetros enteros (evita 0,62 − 0,61 = 0,010000000000000009). */
  function margenCm(d, crit) {
    return Math.round((d - crit) * 100);
  }

  /* Δ de la planilla de DIRCAS: medido − crítico, en metros con dos decimales. */
  function delta(d, crit) {
    return margenCm(d, crit) / 100;
  }

  function estado(d, crit, desbordando) {
    if (d == null || !isFinite(d)) return "sindato";
    if (desbordando || d <= 0) return "desborde";
    const m = margenCm(d, crit);
    if (m <= 0) return "critico";
    if (m <= Math.round(CONFIG.ATENCION_M * 100)) return "atencion";
    return "normal";
  }

  const ROTULO = { normal: "Normal", atencion: "Atención", critico: "Crítico", desborde: "Desborde", sindato: "Sin dato" };
  const GRAVEDAD = { sindato: 0, normal: 1, atencion: 2, critico: 3, desborde: 4 };

  /* Mediciones válidas de una boca hasta el instante T, de la más vieja a la más nueva. */
  function serie(mediciones, br, T) {
    return mediciones
      .filter((m) => m.br === br && !m.anulada && (T == null || m.t <= T))
      .sort((a, b) => a.t - b.t);
  }

  /* cm por minuto; positivo = el agua sube (la distancia a la tapa baja). */
  function velocidad(previa, ultima) {
    if (!previa || !ultima) return null;
    const min = (ultima.t - previa.t) / 60000;
    if (min <= 0 || min > CONFIG.VEL_INTERVALO_MAX_MIN) return null;
    return ((previa.d - ultima.d) * 100) / min;
  }

  function tendencia(vel) {
    if (vel == null) return null;
    if (Math.abs(vel) < CONFIG.ESTABLE_CM_MIN) return "estable";
    return vel > 0 ? "sube" : "baja";
  }

  /* Minutos hasta el crítico si sigue al mismo ritmo. Es una proyección lineal, no una medición. */
  function minutosAlCritico(mCm, vel) {
    if (vel == null || vel < CONFIG.ESTABLE_CM_MIN || mCm <= 0) return null;
    return mCm / vel;
  }

  function resumenBoca(boca, mediciones, T, eventoAbierto) {
    const s = serie(mediciones, boca.br, T);
    const ultima = s[s.length - 1] || null;
    const previa = s[s.length - 2] || null;
    if (!ultima) {
      return { boca, ultima: null, previa: null, estado: "sindato", margenCm: null, vel: null, tend: null, eta: null, edadMin: null, viejo: true, serie: s };
    }
    const mCm = margenCm(ultima.d, boca.crit);
    const vel = velocidad(previa, ultima);
    const edadMin = Math.max(0, (T - ultima.t) / 60000);
    const limiteH = eventoAbierto ? CONFIG.VIEJO_H_EVENTO : CONFIG.VIEJO_H_NORMAL;
    return {
      boca, ultima, previa, serie: s,
      estado: estado(ultima.d, boca.crit, ultima.des),
      margenCm: mCm,
      vel,
      tend: tendencia(vel),
      eta: minutosAlCritico(mCm, vel),
      edadMin,
      viejo: edadMin > limiteH * 60,
    };
  }

  /* Estado de cada plan según las novedades cargadas hasta T. */
  function estadoPlanes(novedades, T) {
    const A = { estado: "inactivo", desde: null };
    const B = { estado: "inactivo", desde: null, caudal: null, rpm: null };
    novedades
      .filter((n) => !n.anulada && n.t <= T)
      .sort((a, b) => a.t - b.t)
      .forEach((n) => {
        switch (n.tipo) {
          case "a_inicio": A.estado = "activo"; A.desde = n.t; break;
          case "a_fin": A.estado = "finalizado"; A.desde = n.t; break;
          case "b_pedido": B.estado = "pedido"; B.desde = n.t; B.caudal = n.caudal ?? null; B.rpm = n.rpm ?? null; break;
          case "b_autorizado": B.estado = "autorizado"; B.desde = n.t; if (n.caudal != null) B.caudal = n.caudal; break;
          case "b_rechazado": B.estado = "rechazado"; B.desde = n.t; break;
          case "b_encendido": B.estado = "activo"; B.desde = n.t; if (n.caudal != null) B.caudal = n.caudal; if (n.rpm != null) B.rpm = n.rpm; break;
          case "b_caudal": if (n.caudal != null) B.caudal = n.caudal; if (n.rpm != null) B.rpm = n.rpm; break;
          case "b_apagado": B.estado = "finalizado"; B.desde = n.t; break;
        }
      });
    return { A, B };
  }

  /* Cuándo se recuperó el nivel en las bocas de un plan: la primera vez, después del último
     momento en que alguna estuvo en el crítico o desbordando, en que TODAS volvieron a tener
     una medición por encima del crítico. El bombeo se corta FIN_PLAN_MIN después.
     Devuelve { tCritico, tRecupera, tCorte } o null si nunca llegó al crítico o todavía no se recuperó. */
  function recuperacion(bocas, mediciones, T) {
    if (!bocas.length) return null;
    const nros = new Set(bocas.map((b) => b.br));
    const crit = Object.fromEntries(bocas.map((b) => [b.br, b.crit]));
    const ms = mediciones.filter((m) => !m.anulada && m.t <= T && nros.has(m.br));
    const enCritico = (m) => m.des || margenCm(m.d, crit[m.br]) <= 0;
    let tCritico = null;
    ms.forEach((m) => { if (enCritico(m) && (tCritico == null || m.t > tCritico)) tCritico = m.t; });
    if (tCritico == null) return null;
    let tRecupera = -Infinity;
    for (const br of nros) {
      const despues = ms.filter((m) => m.br === br && m.t > tCritico).map((m) => m.t);
      if (!despues.length) return null;
      tRecupera = Math.max(tRecupera, Math.min.apply(null, despues));
    }
    return { tCritico, tRecupera, tCorte: tRecupera + CONFIG.FIN_PLAN_MIN * 60000 };
  }

  /* Avisos de carga. nivel "error" impide guardar ese valor (no es un número, es negativo o supera
     la profundidad de la boca); "aviso" sólo pide mirar de nuevo. */
  function validar(d, boca, previa, t, ahora) {
    const av = [];
    if (d == null) return av;
    if (!isFinite(d)) { av.push({ nivel: "error", txt: "No es un número. Escribí los metros, por ejemplo 0,85." }); return av; }
    if (d < 0) { av.push({ nivel: "error", txt: "No puede ser negativo. Si el agua sale por la tapa, poné 0 y marcá «está desbordando»." }); return av; }
    if (boca.prof != null && d > boca.prof) {
      const sug = d / 100;
      av.push({ nivel: "error", txt: "Es más que la profundidad de la boca (" + fmtM(boca.prof) + " m). ¿Lo cargaste en centímetros? En metros sería " + fmtM(sug) + "." });
      return av;
    }
    if (previa && isFinite(previa.d)) {
      const min = (t - previa.t) / 60000;
      if (min >= 0 && min <= CONFIG.SALTO_VENTANA_MIN && Math.abs(d - previa.d) > CONFIG.SALTO_AVISO_M) {
        av.push({ nivel: "aviso", txt: "Cambió más de 1 m respecto de la medición anterior (" + fmtM(previa.d) + " m). Revisá el número." });
      }
    }
    if (ahora != null && t > ahora + 5 * 60000) av.push({ nivel: "aviso", txt: "La hora de la ronda está en el futuro." });
    return av;
  }

  const dos = (n) => String(n).padStart(2, "0");

  /* Mensaje para el grupo de WhatsApp, en el formato que AySAM ya usa.
     partes = {dia, mes, anio, hora, min} en hora de Mendoza. */
  function mensajeRonda(partes, items, bocas) {
    const lin = ["Fecha " + dos(partes.dia) + "/" + dos(partes.mes) + "/" + partes.anio, dos(partes.hora) + ":" + dos(partes.min) + "h", ""];
    const alertas = [];
    items.forEach((it) => {
      const b = bocas.find((x) => x.br === it.br);
      lin.push("* BR" + dos(it.br) + " Nivel líquido " + fmtM(it.d) + "m." + (it.des ? " DESBORDANDO." : ""));
      if (!b) return;
      const e = estado(it.d, b.crit, it.des);
      if (e === "desborde") alertas.push("BR" + dos(it.br) + " DESBORDA. Plan " + b.plan + ".");
      else if (e === "critico") alertas.push("BR" + dos(it.br) + (margenCm(it.d, b.crit) < 0 ? " superó el" : " llegó al") + " nivel crítico (" + fmtM(b.crit) + "m). Plan " + b.plan + ".");
    });
    if (alertas.length) { lin.push(""); alertas.forEach((a) => lin.push(a)); }
    return lin.join("\n");
  }

  /* Lluvia de cada estación (AEMSA) entre dos horas.
     lecturas: [{est, t, dia, int}] con «dia» = lluvia acumulada del día en mm (se reinicia
     una vez por día) e «int» = intensidad en mm/h. La lluvia del período es la suma de lo
     que fue subiendo el acumulado; si baja, es que se reinició y cuenta desde cero.
     La base es la última lectura anterior a «desde» (si no hay, la primera del período).
     Devuelve [{est, mm, intMax, tIntMax, tPrimera, ultima}] ordenado por lluvia, mayor primero. */
  function lluviaPeriodo(lecturas, desde, hasta) {
    const porEst = {};
    lecturas.forEach((x) => { if (x.t <= hasta) (porEst[x.est] = porEst[x.est] || []).push(x); });
    const out = [];
    Object.keys(porEst).forEach((est) => {
      const ls = porEst[est].slice().sort((a, b) => a.t - b.t);
      const antes = ls.filter((x) => x.t < desde && x.dia != null);
      let prev = antes.length ? Number(antes[antes.length - 1].dia) : null;
      const r = { est, mm: 0, intMax: null, tIntMax: null, tPrimera: null, ultima: null };
      ls.filter((x) => x.t >= desde).forEach((x) => {
        if (x.int != null && (r.intMax == null || Number(x.int) > r.intMax)) { r.intMax = Number(x.int); r.tIntMax = x.t; }
        if (x.dia != null) {
          const d = Number(x.dia);
          if (prev != null) {
            const inc = d >= prev ? d - prev : d;
            if (inc > 0 && r.tPrimera == null) r.tPrimera = x.t;
            r.mm += inc;
          }
          prev = d;
        }
        r.ultima = x;
      });
      if (!r.ultima) return;
      r.mm = Math.round(r.mm * 100) / 100;
      out.push(r);
    });
    return out.sort((a, b) => b.mm - a.mm || a.est.localeCompare(b.est));
  }

  /* Pronóstico de lluvia de las próximas horas.
     corrida: {t, puntos: [{punto, t0, mm: [...], prob: [...]}]}: t = cuándo se bajó (ms),
     t0 = hora de mm[0] (ms) y una posición por hora. Sólo se miran las horas desde la actual
     hasta CONFIG.PRONOSTICO_H más adelante.
     Devuelve {nivel 0/1/2, mm1, mm6, mm24, t6 (primera hora con lluvia de las 6 h más lluviosas), tPico (hora más lluviosa),
     punto (el de más lluvia), demora ([min, max] horas hasta las bocas, si es un punto lejano), prob (probabilidad máxima de esas 6 h), total, edadH, viejo,
     horas: [{t, mm, prob}] con lo máximo de todos los puntos en cada hora} o null si no hay datos. */
  function pronostico(corrida, ahora) {
    if (!corrida || !corrida.puntos || !corrida.puntos.length) return null;
    const H = 3600000, desde = Math.floor(ahora / H) * H, hasta = desde + CONFIG.PRONOSTICO_H * H;
    const suma = (a, i, n) => { let x = 0; for (let k = i; k < i + n && k < a.length; k++) x += a[k].mm; return x; };
    const comb = {};
    let peor = null;
    corrida.puntos.forEach((p) => {
      const hs = [];
      (p.mm || []).forEach((v, i) => {
        const t = p.t0 + i * H;
        if (t < desde || t >= hasta) return;
        const mm = Math.max(0, Number(v) || 0), pr = p.prob && p.prob[i] != null ? Number(p.prob[i]) : null;
        hs.push({ t, mm, prob: pr });
        const c = comb[t] || (comb[t] = { t, mm: 0, prob: null });
        c.mm = Math.max(c.mm, mm);
        if (pr != null) c.prob = Math.max(c.prob == null ? 0 : c.prob, pr);
      });
      if (!hs.length) return;
      const r = { punto: p.punto, mm1: 0, tPico: hs[0].t, mm6: 0, t6: hs[0].t, mm24: 0, prob: null, total: 0 };
      hs.forEach((h, i) => {
        r.total += h.mm;
        if (h.mm > r.mm1) { r.mm1 = h.mm; r.tPico = h.t; }
        const s6 = suma(hs, i, 6), s24 = suma(hs, i, 24);
        if (s6 > r.mm6) { r.mm6 = s6; r.t6 = h.t; }
        if (s24 > r.mm24) r.mm24 = s24;
      });
      // Dentro de las 6 h más lluviosas: desde cuándo llueve y la probabilidad más alta.
      const w = hs.filter((h) => h.t >= r.t6 && h.t < r.t6 + 6 * H);
      const primera = w.find((h) => h.mm > 0); if (primera) r.t6 = primera.t;
      w.forEach((h) => { if (h.prob != null) r.prob = Math.max(r.prob == null ? 0 : r.prob, h.prob); });
      r.nivel = nivelLluvia(r.mm6, r.mm24);
      if (!peor || r.nivel > peor.nivel || (r.nivel === peor.nivel && (r.mm24 > peor.mm24 || (r.mm24 === peor.mm24 && r.mm6 > peor.mm6)))) peor = r;
    });
    if (!peor) return null;
    const red = (x) => Math.round(x * 10) / 10;
    const edadH = (ahora - corrida.t) / H;
    return { nivel: peor.nivel, mm1: red(peor.mm1), mm6: red(peor.mm6), mm24: red(peor.mm24), t6: peor.t6, tPico: peor.tPico,
      punto: peor.punto, demora: CONFIG.DEMORA_PUNTO_H[peor.punto] || null, prob: peor.prob, total: red(peor.total), edadH, viejo: edadH > CONFIG.PRONOSTICO_VIEJO_H,
      horas: Object.keys(comb).map(Number).sort((a, b) => a - b).map((t) => ({ t, mm: red(comb[t].mm), prob: comb[t].prob })) };
  }
  function nivelLluvia(mm6, mm24) {
    const F = CONFIG.LLUVIA_FUERTE, P = CONFIG.LLUVIA_POSIBLE;
    return mm6 >= F.mm6 || mm24 >= F.mm24 ? 2 : mm6 >= P.mm6 || mm24 >= P.mm24 ? 1 : 0;
  }

  /* Fecha y hora de Mendoza → milisegundos. Argentina está en UTC−3 todo el año (sin horario de verano). */
  function mendozaMs(p) {
    return Date.UTC(p.anio, p.mes - 1, p.dia, p.hora, p.min) + 3 * 3600000;
  }

  /* Lee mensajes del grupo de WhatsApp pegados tal como vienen, uno o varios juntos.
     Reconoce el formato que usa AySAM:
         Fecha 15/01/2027
         20:20h
         * BR08 Nivel líquido 1,45m.
     con o sin el encabezado que agrega WhatsApp al copiar
     («[20:32, 15/1/2027] Nombre: …» o «15/1/27, 20:32 - Nombre: …»).
     Devuelve { rondas: [{p, items: [{br, d, des}], autor}], avisos: [{p, txt, autor}], problemas: [texto] }
     con p = {dia, mes, anio, hora, min} en hora de Mendoza. Los textos sin mediciones quedan como avisos. */
  function leerMensajes(texto) {
    const anio = (s) => (s.length === 2 ? 2000 + Number(s) : Number(s));
    const bloques = [];
    let b = null;
    const nuevo = (base) => { b = Object.assign({ fecha: null, hora: null, msg: null, autor: null, items: [], texto: [] }, base || {}); bloques.push(b); };
    String(texto || "").replace(/\r/g, "").split("\n").forEach((cruda) => {
      let l = cruda.replace(/[‎‏‪-‮]/g, "").trim();
      if (!l) return;
      let m;
      // Encabezado de WhatsApp: empieza otro mensaje.
      if ((m = l.match(/^\[(\d{1,2}):(\d{2})(?::\d{2})?,\s*(\d{1,2})\/(\d{1,2})\/(\d{2,4})\]\s*([^:]{1,60}):\s*(.*)$/))) {
        nuevo({ msg: { dia: +m[3], mes: +m[4], anio: anio(m[5]), hora: +m[1], min: +m[2] }, autor: m[6].trim() });
        l = m[7].trim();
      } else if ((m = l.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4}),?\s+(\d{1,2}):(\d{2})\s*[-–]\s*([^:]{1,60}):\s*(.*)$/))) {
        nuevo({ msg: { dia: +m[1], mes: +m[2], anio: anio(m[3]), hora: +m[4], min: +m[5] }, autor: m[6].trim() });
        l = m[7].trim();
      }
      if (!l) return;
      if ((m = l.match(/^fecha\s*:?\s*(\d{1,2})\/(\d{1,2})\/(\d{2,4})\b/i))) {
        // «Fecha» abre un mensaje nuevo, salvo que sea la primera línea del que abrió el encabezado.
        if (!b || b.fecha || b.hora || b.items.length || b.texto.length) nuevo();
        b.fecha = { dia: +m[1], mes: +m[2], anio: anio(m[3]) };
        return;
      }
      if ((m = l.match(/^(?:hora\s*:?\s*)?(\d{1,2})[:.](\d{2})\s*(?:h|hs|hrs|horas)?\.?$/i))) {
        if (!b) nuevo();
        else if (b.hora && b.items.length) nuevo({ fecha: b.fecha, msg: b.msg, autor: b.autor });
        b.hora = { hora: +m[1], min: +m[2] };
        return;
      }
      if ((m = l.match(/\bBR\s*0*(\d{1,3})\b(.*)$/i))) {
        const resto = m[2], num = resto.match(/(\d+(?:[.,]\d+)?)/), des = /desbord/i.test(resto);
        if (num || des) {
          if (!b) nuevo();
          const it = { br: +m[1], d: num ? Number(num[1].replace(",", ".")) : 0, des };
          b.items = b.items.filter((x) => x.br !== it.br).concat([it]);
          return;
        }
      }
      if (!b) nuevo();
      b.texto.push(l.replace(/^[*•\-]\s*/, ""));
    });
    const rondas = [], avisos = [], problemas = [];
    bloques.forEach((x) => {
      const f = x.fecha || x.msg, h = x.hora || x.msg;
      const p = f && h ? { dia: f.dia, mes: f.mes, anio: f.anio, hora: h.hora, min: h.min } : null;
      const valida = p && p.mes >= 1 && p.mes <= 12 && p.dia >= 1 && p.dia <= 31 && p.hora <= 23 && p.min <= 59;
      if (x.items.length) {
        if (valida) rondas.push({ p, items: x.items.sort((a, c) => a.br - c.br), autor: x.autor });
        else problemas.push("Mediciones sin fecha u hora: " + x.items.map((it) => "BR " + it.br).join(", ") + ".");
      }
      if (x.texto.length) {
        const txt = x.texto.join(" ");
        if (valida) avisos.push({ p, txt, autor: x.autor });
        else problemas.push("Texto sin fecha ni hora: «" + (txt.length > 60 ? txt.slice(0, 57) + "…" : txt) + "».");
      }
    });
    return { rondas, avisos, problemas };
  }

  const api = { CONFIG, ROTULO, GRAVEDAD, parseNumero, fmtM, margenCm, delta, estado, serie, velocidad, tendencia, minutosAlCritico, resumenBoca, estadoPlanes, recuperacion, lluviaPeriodo, pronostico, nivelLluvia, validar, mensajeRonda, mendozaMs, leerMensajes };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else raiz.Logica = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
