// Pruebas de las reglas de cálculo, con valores de ejemplo (no son mediciones reales).
// Uso: node --test pruebas/logica.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const L = require("../src/logica.js");

// Boca de ejemplo: nivel crítico a 0,70 m de la tapa, 5 m de profundidad.
const BOCA = { br: 1, crit: 0.70, prof: 5.0, plan: "A" };
const BOCA_B = { br: 2, crit: 0.60, prof: 4.0, plan: "B" };
const T0 = Date.parse("2026-01-10T18:00:00-03:00");
const MIN = 60000;
const med = (min, d, extra) => Object.assign({ t: T0 + min * MIN, br: 1, d, des: false, anulada: false }, extra);

test("margen en centímetros enteros, sin errores de coma flotante", () => {
  assert.equal(L.margenCm(0.62, 0.61), 1);
  assert.equal(L.margenCm(0.80, 0.80), 0);
  assert.equal(L.margenCm(0.55, 0.70), -15);
  assert.equal(L.delta(1.45, 0.70), 0.75);
});

test("estados: normal, atención a 30 cm o menos, crítico en 0, desborde", () => {
  assert.equal(L.estado(1.01, 0.70, false), "normal");
  assert.equal(L.estado(1.00, 0.70, false), "atencion");
  assert.equal(L.estado(0.71, 0.70, false), "atencion");
  assert.equal(L.estado(0.70, 0.70, false), "critico");
  assert.equal(L.estado(0.40, 0.70, false), "critico");
  assert.equal(L.estado(0, 0.70, false), "desborde");
  assert.equal(L.estado(0.40, 0.70, true), "desborde");
  assert.equal(L.estado(null, 0.70, false), "sindato");
});

test("velocidad y tiempo al crítico con dos mediciones cercanas", () => {
  const r = L.resumenBoca(BOCA, [med(0, 1.50), med(50, 0.80)], T0 + 50 * MIN, true);
  assert.equal(Math.round(r.vel * 100) / 100, 1.4); // 70 cm en 50 min
  assert.equal(r.tend, "sube");
  assert.equal(r.margenCm, 10);
  assert.equal(Math.round(r.eta), 7);
  assert.equal(r.estado, "atencion");
});

test("sin velocidad si pasaron más de 2 h entre mediciones", () => {
  const r = L.resumenBoca(BOCA, [med(0, 1.50), med(121, 1.20)], T0 + 121 * MIN, true);
  assert.equal(r.vel, null);
  assert.equal(r.tend, null);
  assert.equal(r.eta, null);
});

test("si el agua baja o está en el crítico no hay tiempo de llegada", () => {
  assert.equal(L.resumenBoca(BOCA, [med(0, 1.00), med(30, 1.30)], T0 + 30 * MIN, true).tend, "baja");
  assert.equal(L.resumenBoca(BOCA, [med(0, 1.00), med(30, 1.30)], T0 + 30 * MIN, true).eta, null);
  assert.equal(L.resumenBoca(BOCA, [med(0, 1.00), med(30, 0.70)], T0 + 30 * MIN, true).eta, null);
  assert.equal(L.resumenBoca(BOCA, [med(0, 1.00), med(30, 1.00)], T0 + 30 * MIN, true).tend, "estable");
});

test("dato viejo: más de 2 h con evento abierto, más de 8 h sin evento", () => {
  const m = [med(0, 1.00)];
  assert.equal(L.resumenBoca(BOCA, m, T0 + 119 * MIN, true).viejo, false);
  assert.equal(L.resumenBoca(BOCA, m, T0 + 121 * MIN, true).viejo, true);
  assert.equal(L.resumenBoca(BOCA, m, T0 + 121 * MIN, false).viejo, false);
  assert.equal(L.resumenBoca(BOCA, m, T0 + 479 * MIN, false).viejo, false);
  assert.equal(L.resumenBoca(BOCA, m, T0 + 481 * MIN, false).viejo, true);
});

test("sin mediciones, una boca queda sin dato", () => {
  const r = L.resumenBoca(BOCA, [], T0, true);
  assert.equal(r.estado, "sindato");
  assert.equal(r.ultima, null);
  assert.equal(r.viejo, true);
});

test("las mediciones anuladas y las posteriores al momento elegido no cuentan", () => {
  const m = [med(0, 1.50), med(30, 0.90, { anulada: true }), med(60, 0.50)];
  assert.equal(L.resumenBoca(BOCA, m, T0 + 45 * MIN, true).ultima.d, 1.50);
  assert.equal(L.resumenBoca(BOCA, m, T0 + 60 * MIN, true).ultima.d, 0.50);
});

test("lectura de números: coma, punto, unidad, vacío y basura", () => {
  assert.equal(L.parseNumero("0,85"), 0.85);
  assert.equal(L.parseNumero("0.85"), 0.85);
  assert.equal(L.parseNumero(" 0,85 m"), 0.85);
  assert.equal(L.parseNumero(",8"), 0.8);
  assert.equal(L.parseNumero("2"), 2);
  assert.equal(L.parseNumero(""), null);
  assert.equal(L.parseNumero("   "), null);
  assert.ok(Number.isNaN(L.parseNumero("abc")));
  assert.ok(Number.isNaN(L.parseNumero("1,2,3")));
  assert.equal(L.parseNumero("-0,5"), -0.5);
});

test("avisos de carga: negativo y más que la profundidad traban; el salto y la hora futura avisan", () => {
  const t = T0 + 40 * MIN, previa = { t: T0, d: 0.85 };
  assert.equal(L.validar(-0.5, BOCA, previa, t, t)[0].nivel, "error");
  assert.equal(L.validar(NaN, BOCA, previa, t, t)[0].nivel, "error");
  assert.ok(L.validar(85, BOCA, previa, t, t).some((a) => a.nivel === "error" && a.txt.includes("0,85")));
  assert.ok(L.validar(2.0, BOCA, previa, t, t).some((a) => a.nivel === "aviso" && a.txt.includes("más de 1 m")));
  assert.equal(L.validar(0.80, BOCA, previa, t, t).length, 0);
  assert.ok(L.validar(0.80, BOCA, previa, t + 60 * MIN, t).some((a) => a.txt.includes("futuro")));
  assert.equal(L.validar(null, BOCA, previa, t, t).length, 0);
});

test("estado de los planes según las novedades", () => {
  const nov = [
    { t: T0 + 10 * MIN, tipo: "a_inicio" },
    { t: T0 + 20 * MIN, tipo: "b_pedido", caudal: 150, rpm: 1000 },
    { t: T0 + 30 * MIN, tipo: "b_encendido" },
    { t: T0 + 40 * MIN, tipo: "b_caudal", caudal: 200 },
    { t: T0 + 50 * MIN, tipo: "b_apagado", anulada: true },
    { t: T0 + 60 * MIN, tipo: "a_fin" },
  ];
  assert.equal(L.estadoPlanes(nov, T0).A.estado, "inactivo");
  assert.equal(L.estadoPlanes(nov, T0 + 15 * MIN).A.estado, "activo");
  const p25 = L.estadoPlanes(nov, T0 + 25 * MIN);
  assert.deepEqual([p25.B.estado, p25.B.caudal, p25.B.rpm], ["pedido", 150, 1000]);
  const p55 = L.estadoPlanes(nov, T0 + 55 * MIN);
  assert.deepEqual([p55.B.estado, p55.B.caudal, p55.A.estado], ["activo", 200, "activo"]);
  assert.equal(L.estadoPlanes(nov, T0 + 60 * MIN).A.estado, "finalizado");
});

test("mensaje para el grupo: formato, llegó / superó el crítico y desborde", () => {
  const txt = L.mensajeRonda({ dia: 5, mes: 1, anio: 2026, hora: 9, min: 5 }, [{ br: 1, d: 0.70 }, { br: 2, d: 0.45 }], [BOCA, BOCA_B]);
  assert.equal(txt, ["Fecha 05/01/2026", "09:05h", "", "* BR01 Nivel líquido 0,70m.", "* BR02 Nivel líquido 0,45m.", "", "BR01 llegó al nivel crítico (0,70m). Plan A.", "BR02 superó el nivel crítico (0,60m). Plan B."].join("\n"));
  const des = L.mensajeRonda({ dia: 5, mes: 1, anio: 2026, hora: 9, min: 5 }, [{ br: 1, d: 0, des: true }], [BOCA]);
  assert.ok(des.includes("DESBORDANDO") && des.includes("BR01 DESBORDA. Plan A."));
  const normal = L.mensajeRonda({ dia: 5, mes: 1, anio: 2026, hora: 9, min: 5 }, [{ br: 1, d: 1.80 }], [BOCA]);
  assert.equal(normal.split("\n").length, 4);
});

test("recuperación: el bombeo se corta 1 h después de que todas las bocas del plan salen del crítico", () => {
  const A1 = { br: 1, crit: 0.70, plan: "A" }, A2 = { br: 2, crit: 0.80, plan: "A" };
  const m = (min, br, d, extra) => Object.assign({ t: T0 + min * MIN, br, d, des: false, anulada: false }, extra);
  const serie = [m(0, 1, 1.20), m(0, 2, 1.30), m(30, 1, 0.65), m(30, 2, 0.90), m(60, 1, 0.75), m(60, 2, 0.78), m(90, 1, 0.90), m(120, 2, 0.95)];
  // Nunca llegó al crítico: no hay nada que cortar.
  assert.equal(L.recuperacion([A1, A2], serie, T0 + 20 * MIN), null);
  // BR 2 sigue en el crítico a los 60 min: todavía no se recuperó.
  assert.equal(L.recuperacion([A1, A2], serie, T0 + 70 * MIN), null);
  // A los 90 min BR 1 está bien, pero falta una medición de BR 2 posterior al crítico.
  assert.equal(L.recuperacion([A1, A2], serie, T0 + 100 * MIN), null);
  // A los 120 min las dos están por encima: se recuperó a los 120 y se corta a los 180.
  const r = L.recuperacion([A1, A2], serie, T0 + 130 * MIN);
  assert.deepEqual([r.tCritico, r.tRecupera, r.tCorte].map((x) => (x - T0) / MIN), [60, 120, 180]);
  // Si vuelve a subir, cuenta el último cruce.
  assert.equal(L.recuperacion([A1, A2], serie.concat([m(150, 1, 0.70)]), T0 + 160 * MIN), null);
  // Lo anulado no cuenta, y un desborde marcado cuenta como crítico.
  assert.equal(L.recuperacion([A1], [m(0, 1, 0.60, { anulada: true }), m(30, 1, 1.0)], T0 + 40 * MIN), null);
  assert.equal(L.recuperacion([A1], [m(0, 1, 1.5, { des: true }), m(30, 1, 1.0)], T0 + 40 * MIN).tRecupera, T0 + 30 * MIN);
});

test("lluvia del período: suma lo que sube el acumulado, aguanta el reinicio diario y los huecos", () => {
  const L1 = (min, dia, int, est = "Estación 1") => ({ est, t: T0 + min * MIN, dia, int });
  const ls = [
    L1(-60, 0.5, 0),           // antes del período: es la base
    L1(10, 0.5, 0), L1(20, 2.0, 12), L1(30, 6.5, 30), L1(40, null, null), L1(50, 7.0, 2),
    L1(60, 0.25, 1),           // se reinició el acumulado del día: cuenta 0,25
    L1(500, 9, 0),             // fuera del período
    L1(20, 1, 6, "Estación 2"), L1(30, 1, 0, "Estación 2"),   // sin base anterior: la primera no cuenta
  ];
  const r = L.lluviaPeriodo(ls, T0, T0 + 120 * MIN);
  assert.deepEqual(r.map((x) => [x.est, x.mm]), [["Estación 1", 6.75], ["Estación 2", 0]]);
  assert.deepEqual([r[0].intMax, r[0].tIntMax, r[0].tPrimera], [30, T0 + 30 * MIN, T0 + 20 * MIN]);
  assert.equal(r[0].ultima.t, T0 + 60 * MIN);
  assert.deepEqual([r[1].intMax, r[1].tPrimera], [6, null]);
  assert.deepEqual(L.lluviaPeriodo([], T0, T0 + MIN), []);
  // Las dos cubren el período (la 2 empieza 20 min después: dentro de las 2 h).
  assert.deepEqual(r.map((x) => x.cubre), [true, true]);
});

test("lluvia del período: una estación que se empezó a guardar después del inicio no figura con 0 mm de todo el período", () => {
  const L1 = (min, dia, est) => ({ est, t: T0 + min * MIN, dia, int: 0 });
  const ls = [L1(-60, 0, "Vieja"), L1(30, 4, "Vieja"), L1(600, 0, "Nueva"), L1(660, 0, "Nueva")];
  const r = L.lluviaPeriodo(ls, T0, T0 + 900 * MIN);
  assert.deepEqual(r.map((x) => [x.est, x.mm, x.cubre, x.datosDesde]), [["Vieja", 4, true, null], ["Nueva", 0, false, T0 + 600 * MIN]]);
});

test("mensajes del grupo: con y sin encabezado de WhatsApp, avisos y lo que no se entiende", () => {
  const txt = [
    "[20:32, 10/1/2026] Técnico de guardia: Fecha 10/01/2026",
    "20:20h",
    "",
    "* BR01 Nivel líquido 1,47m.",
    "* BR02 nivel líquido 1.62 m",
    "[20:40, 10/1/2026] Técnico de guardia: No hay colapso. Se sigue midiendo.",
    "",
    "Fecha 10/01/2026",
    "18:45h",
    "Se informa que hay carga hidráulica.",
    "* BR01 Nivel líquido 1,11m.",
    "* BR02 desbordando",
    "10/1/26, 21:05 - Técnico de guardia: * BR01 Nivel líquido 2,04m.",
    "* BR 7 sin novedades",
    "* BR01 Nivel líquido 0,9m.",
  ].join("\n");
  const r = L.leerMensajes(txt);
  assert.deepEqual(r.rondas.map((x) => [x.p.dia, x.p.mes, x.p.anio, x.p.hora, x.p.min, x.autor, x.items.map((i) => [i.br, i.d, i.des])]), [
    [10, 1, 2026, 20, 20, "Técnico de guardia", [[1, 1.47, false], [2, 1.62, false]]],
    [10, 1, 2026, 18, 45, null, [[1, 1.11, false], [2, 0, true]]],
    // Sin «Fecha» ni hora: vale la hora del mensaje; si una BR se repite, queda la última.
    [10, 1, 2026, 21, 5, "Técnico de guardia", [[1, 0.9, false]]],
  ]);
  assert.deepEqual(r.avisos.map((x) => [x.p.hora + ":" + x.p.min, x.txt]), [
    ["20:40", "No hay colapso. Se sigue midiendo."],
    ["18:45", "Se informa que hay carga hidráulica."],
    ["21:5", "BR 7 sin novedades"],
  ]);
  assert.deepEqual(r.problemas, []);
  assert.deepEqual(L.leerMensajes("* BR01 Nivel líquido 1,20m").problemas, ["Mediciones sin fecha u hora: BR 1."]);
  // Hora de Mendoza: UTC−3.
  assert.equal(new Date(L.mendozaMs({ dia: 10, mes: 1, anio: 2026, hora: 20, min: 20 })).toISOString(), "2026-01-10T23:20:00.000Z");
});

test("pronóstico de lluvia: suma las ventanas de 6 y 24 h desde la hora actual y toma el peor punto", () => {
  const H = 3600000, ahora = Date.UTC(2027, 0, 15, 12, 30);
  const t0 = Date.UTC(2027, 0, 15, 10);           // empieza 2 h antes: esas horas no cuentan
  const seco = { punto: "Seco", t0, mm: Array(50).fill(0), prob: Array(50).fill(0) };
  const mm = Array(50).fill(0); mm[0] = 30; mm[1] = 30;          // pasado: no cuenta
  mm[6] = 2; mm[7] = 4; mm[8] = 3; mm[9] = 1;                    // 10 mm entre las 16 y las 20
  const prob = Array(50).fill(10); prob[7] = 80;
  const c = { t: ahora - 2 * H, puntos: [seco, { punto: "Lluvioso", t0, mm, prob }] };
  const p = L.pronostico(c, ahora);
  assert.equal(p.punto, "Lluvioso");
  assert.deepEqual([p.mm1, p.mm6, p.mm24, p.nivel], [4, 10, 10, 1]);
  assert.equal(p.t6, t0 + 6 * H);
  assert.equal(p.tPico, t0 + 7 * H);
  assert.equal(p.prob, 80);
  assert.equal(p.viejo, false);
  assert.equal(p.horas[0].t, Date.UTC(2027, 0, 15, 12));
  assert.equal(p.horas.length, 48);
  // Los cortes: 15 mm en 6 h o 25 en 24 h es «fuerte»; 5 en 6 h o 10 en 24 h, «posible».
  assert.deepEqual([L.nivelLluvia(4.9, 9.9), L.nivelLluvia(5, 0), L.nivelLluvia(0, 10), L.nivelLluvia(15, 0), L.nivelLluvia(0, 25)], [0, 1, 1, 2, 2]);
  // Pronóstico viejo y sin datos.
  assert.equal(L.pronostico({ ...c, t: ahora - 7 * H }, ahora).viejo, true);
  assert.equal(L.pronostico(null, ahora), null);
  assert.equal(L.pronostico({ t: ahora, puntos: [] }, ahora), null);
  // Un punto de la cuenca trae la demora hasta las bocas; uno de afuera, no.
  assert.equal(p.demora, null);
  assert.equal(p.hastaMadrugada, false);
  const lujan = L.pronostico({ t: ahora, puntos: [seco, { punto: "Luján y Chacras", t0, mm, prob }] }, ahora);
  assert.deepEqual(lujan.demora, L.CONFIG.DEMORA_PUNTO_H["Luján y Chacras"]);
  // Llueve desde las 16 UTC = 13 h de Mendoza: la carga sigue hasta la madrugada. A la mañana, no.
  assert.equal(lujan.hastaMadrugada, true);
  const manana = Array(50).fill(0); manana[22] = 6;                // 08 UTC del día siguiente = 05 h de Mendoza
  assert.equal(L.pronostico({ t: ahora, puntos: [{ punto: "Guaymallén", t0, mm: manana, prob }] }, ahora).hastaMadrugada, false);
});

test("modelo lluvia → bocas: suma las respuestas de cada miembro y cuenta en cuántos se llega al crítico", () => {
  const H = 3600000, paso = 15 * 60000;
  const ahora = Date.UTC(2027, 0, 15, 17, 0);           // 14:00 de Mendoza
  const seco = Array(96).fill(3.0);                     // en seco, el agua a 3 m de la tapa
  const sube = (m) => { const a = Array(120).fill(0); for (let i = 4; i < 12; i++) a[i] = m; return a; };   // sube de 1 a 3 h después
  const tabla = { version: "t", paso_min: 15, horas: [2, 14], laminas: [5, 15],
    seco: { 8: seco, 33: seco },
    resp: { GUA: { 2: { 5: { 8: sube(0.5), 33: sube(0.2) }, 15: { 8: sube(2), 33: sube(0.6) } }, 14: { 5: { 8: sube(0.5), 33: sube(0.2) }, 15: { 8: sube(2), 33: sube(0.6) } } } } };
  const t0 = Date.UTC(2027, 0, 15, 17, 0);
  const lluvia = (mm) => { const a = Array(48).fill(0); a[2] = mm; return a; };   // llueve a las 16 h de Mendoza
  // 3 miembros de un modelo: sin lluvia, 5 mm y 15 mm; 1 de otro modelo: 15 mm. Cada modelo pesa la mitad.
  const miembros = [{ punto: "Guaymallén", t0, modelos: { a: [lluvia(0), lluvia(5), lluvia(15)], b: [lluvia(15)] } }];
  const bocas = [{ br: 8, crit: 1.0 }, { br: 33, crit: 1.0 }];
  const p = L.prediccionBocas({ tabla, miembros, corrida: ahora - H }, {}, bocas, ahora);
  // BR 8 llega al crítico (3 − 2 = 1) sólo con 15 mm: 1/3 de la mitad + la otra mitad = 67 %
  assert.equal(p.bocas[8].pCrit, 67);
  assert.equal(p.bocas[33].pCrit, 0);
  assert.equal(p.bocas[8].tCrit, t0 + 2 * H + 5 * paso);       // 1 h 15 min después de empezar a llover
  assert.deepEqual(p.bocas[8].dMin, [1, 1, 3]);
  assert.equal(p.bocas[8].conMedicion, false);
  // Con 10 mm interpola entre 5 y 15: sube 1,25 m
  const p10 = L.prediccionBocas({ tabla, miembros: [{ punto: "Guaymallén", t0, modelos: { a: [lluvia(10)] } }], corrida: ahora }, {}, bocas, ahora);
  assert.equal(p10.bocas[8].dMin[1], 1.75);
  // Una medición reciente corre el punto de partida: el agua ya está 1 m más arriba que en seco
  const pm = L.prediccionBocas({ tabla, miembros, corrida: ahora }, { 8: { d: 2.0, t: ahora - H } }, bocas, ahora);
  assert.equal(pm.bocas[8].conMedicion, true);
  assert.equal(pm.bocas[8].desde, 2);
  assert.equal(pm.bocas[8].pCrit, 67);                       // con 5 mm queda a 1,5 m: tampoco llega
  assert.equal(pm.bocas[8].pAten, 67);
  assert.deepEqual(pm.bocas[8].dMin, [0, 0, 2]);
  assert.equal(L.prediccionBocas(null, {}, bocas, ahora), null);
  assert.equal(L.prediccionBocas({ tabla, miembros: [{ punto: "Otro", t0, modelos: { a: [lluvia(5)] } }], corrida: ahora }, {}, bocas, ahora), null);
});

test("pronóstico oficial de Contingencias: marca las tormentas del oasis norte, no las de cordillera ni las del sur", () => {
  const ahora = Date.UTC(2026, 11, 4, 14, 0);   // 11:00 del 04/12 en Mendoza
  const of = { t: ahora, fuente: "DCC", dias: [
    { fecha: "2026-12-03", texto: "Tormentas fuertes en el Gran Mendoza.", max: 30, min: 18, alerta: 0 },
    { fecha: "2026-12-04", texto: "Nubosidad variable. Tormentas en el sur provincial. Precipitaciones en cordillera.", max: 26, min: 15, alerta: 0, cielo: "Parcial Nublado" },
    { fecha: "2026-12-05", texto: "Condiciones inestables.\nTormentas de intensidad moderada con inicio en el sur provincial durante la tarde y luego afectando los oasis centro, norte y este. \nPrecipitaciones en cordillera.", max: "32", min: "16", alerta: 0 },
    { fecha: "2026-12-07", texto: "Tormentas afectando los tres oasis cultivados.", max: 32, min: 18, alerta: 0 },
  ] };
  const p = L.pronosticoOficial(of, ahora);
  assert.deepEqual(p.dias.map((d) => [d.fecha, d.cuando, d.lluvia]), [["2026-12-04", "hoy", false], ["2026-12-05", "mañana", true], ["2026-12-07", null, true]]);
  assert.deepEqual(p.dias[1].frases.filter((f) => f.lluvia).map((f) => f.txt.slice(0, 20)), ["Tormentas de intensi"]);
  assert.deepEqual(p.aviso, { cuando: "mañana", alerta: 0, lluvia: true });
  assert.equal(p.dias[1].max, 32);
  // La precordillera de Luján y Las Heras no cuenta; Guaymallén o una tormenta sin lugar, sí. Una alerta cuenta aunque no hable de lluvia.
  assert.equal(L.pronosticoOficial({ dias: [{ fecha: "2026-12-04", texto: "Tormentas en la precordillera del Valle de Uco, Lujan de Cuyo, Las Heras y Malargue durante la tarde y noche." }] }, ahora).aviso, null);
  assert.ok(L.pronosticoOficial({ dias: [{ fecha: "2026-12-04", texto: "Tormentas aisladas en Guaymallén y Maipú." }] }, ahora).aviso);
  assert.ok(L.pronosticoOficial({ dias: [{ fecha: "2026-12-04", texto: "Chaparrones por la noche." }] }, ahora).aviso);
  assert.deepEqual(L.pronosticoOficial({ dias: [{ fecha: "2026-12-04", texto: "Viento Zonda.", alerta: 2 }] }, ahora).aviso, { cuando: "hoy", alerta: 2, lluvia: false });
  assert.equal(L.pronosticoOficial(null, ahora), null);
  assert.equal(L.pronosticoOficial({ dias: [{ fecha: "2026-12-01", texto: "x" }] }, ahora), null);
});

test("planilla en CSV: punto y coma, comillas, acentos y textos que parecen fórmulas", () => {
  const txt = L.csv(["Fecha", "Δ (m)", "Observaciones"], [
    ["10/01/2026", "-0,12", "Agua; espuma"],
    ["10/01/2026", "0,30", '=HIPERVINCULO("x")'],
    ["10/01/2026", "1,00", "-tapa rota"],
    ["10/01/2026", "0,50", null],
  ]);
  assert.ok(txt.startsWith("﻿Fecha;Δ (m);Observaciones\r\n"));
  const filas = txt.slice(1).split("\r\n");
  assert.equal(filas[1], '10/01/2026;-0,12;"Agua; espuma"');
  assert.equal(filas[2], "10/01/2026;0,30;\"'=HIPERVINCULO(\"\"x\"\")\"");
  assert.equal(filas[3], "10/01/2026;1,00;'-tapa rota");
  assert.equal(filas[4], "10/01/2026;0,50;");
  assert.equal(filas[5], "");
});
