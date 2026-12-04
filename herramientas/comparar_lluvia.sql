-- =====================================================================
-- Lluvia de AEMSA contra lluvia de Contingencias Climáticas (DCC), estación por estación.
-- SÓLO LEE: no cambia nada. Se pega en Supabase → SQL Editor después de una tormenta.
-- Cambiar las fechas de «p» (días de Mendoza, ambos incluidos).
--
-- Para qué: el campo «precipitacion» de la DCC no dice qué mide (base/07_contingencias.sql).
-- Puede ser lo acumulado en la hora (se reinicia cada hora: el total del día es la suma de los
-- máximos de cada hora) o lo de cada registro (el total es la suma). AEMSA da el acumulado del
-- día. La columna de la DCC que más se parezca a la de AEMSA dice cómo leerla.
--
-- Ojo:
--   · AEMSA se reinicia una vez por día; acá se toma el máximo del día de Mendoza. Si la
--     tormenta cruzó la medianoche, mirar los dos días juntos.
--   · Antes del 04/12/2026 a la noche el recolector de la DCC leía 9 minutos por hora: esos
--     días no sirven para comparar (el registro cubre una parte chica de la hora).
-- =====================================================================

with p as (select date '2026-12-05' as desde, date '2026-12-06' as hasta),

aemsa as (
  select translate(lower(estacion), 'áéíóú', 'aeiou') as clave,
         (leido_en at time zone 'America/Argentina/Mendoza')::date as dia,
         max(acumulado_dia_mm) as aemsa_dia_mm,
         max(intensidad_mm_h) as aemsa_intensidad_max,
         count(*) as lecturas_aemsa
  from lluvia, p
  where (leido_en at time zone 'America/Argentina/Mendoza')::date between p.desde and p.hasta
  group by 1, 2),

dcc_reg as (
  select translate(lower(estacion), 'áéíóú', 'aeiou') as clave, estacion,
         leido_en at time zone 'America/Argentina/Mendoza' as t,
         coalesce(precipitacion_mm, 0) as mm
  from lluvia_dcc, p
  where (leido_en at time zone 'America/Argentina/Mendoza')::date between p.desde and p.hasta),

dcc_hora as (
  select clave, t::date as dia, date_trunc('hour', t) as hora, max(mm) as max_hora
  from dcc_reg group by 1, 2, 3),

dcc_hora_dia as (
  select clave, dia, sum(max_hora) as dcc_suma_max_hora_mm from dcc_hora group by 1, 2),

dcc as (
  select r.clave, r.t::date as dia, min(r.estacion) as estacion,
         sum(r.mm) as dcc_suma_registros_mm,
         count(*) filter (where r.mm > 0) as registros_con_lluvia,
         min(r.t) filter (where r.mm > 0) as primera_lluvia,
         max(r.t) filter (where r.mm > 0) as ultima_lluvia
  from dcc_reg r group by 1, 2)

select coalesce(d.estacion, a.clave) as estacion, coalesce(d.dia, a.dia) as dia,
       a.aemsa_dia_mm, d.dcc_suma_registros_mm, h.dcc_suma_max_hora_mm,
       a.aemsa_intensidad_max, a.lecturas_aemsa, d.registros_con_lluvia,
       to_char(d.primera_lluvia, 'HH24:MI') as primera_lluvia, to_char(d.ultima_lluvia, 'HH24:MI') as ultima_lluvia
from aemsa a full join dcc d on d.clave = a.clave and d.dia = a.dia
left join dcc_hora_dia h on h.clave = d.clave and h.dia = d.dia
order by 2, 1;

-- Detalle hora por hora de una estación (cambiar el nombre). Sirve para ver si la DCC «se
-- reinicia» cada hora: con lluvia pareja, el máximo de cada hora crece dentro de la hora y
-- vuelve a cero al empezar la siguiente.
--
-- select date_trunc('hour', leido_en at time zone 'America/Argentina/Mendoza') as hora,
--        count(*) as registros, max(precipitacion_mm) as max_mm, sum(precipitacion_mm) as suma_mm,
--        string_agg(to_char(leido_en at time zone 'America/Argentina/Mendoza', 'MI') || '→' || precipitacion_mm, ' ' order by leido_en) as minuto_mm
-- from lluvia_dcc
-- where estacion = 'Russell' and leido_en >= timestamptz '2026-12-05 00:00-03'
-- group by 1 order by 1;
