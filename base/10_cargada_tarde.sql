-- =====================================================================
-- Niveles en bocas de registro · Hora de llegada de cada medición. 08/12/2026.
--
-- El 08/12 las rondas se cargaron en la app entre 14 min y 3 h después de medir (con la hora de la medición
-- escrita a mano). El visor no tenía forma de mostrarlo. Esta versión de app_datos agrega «rec»: la hora en que la
-- medición llegó a la base, para que el visor diga «cargada 55 min después».
-- Es la misma función de base/01_esquema.sql con ese único campo más. Se puede correr de nuevo.
-- Junto con éste, volver a correr base/09_avisos.sql (el aviso ahora dice «medida a las…, cargada a las…»).
-- =====================================================================

create or replace function app_datos(p_clave text, p_desde timestamptz default null)
returns jsonb
language plpgsql stable security definer set search_path = public, extensions as $$
declare
  k claves;
  ev eventos;
  desde timestamptz;
begin
  k := _clave(p_clave, array['carga', 'visor', 'admin']);
  select * into ev from eventos order by (fin is null) desc, inicio desc limit 1;
  -- Por defecto: desde el inicio del último evento o las últimas 48 h. Nunca más de 60 días.
  desde := greatest(coalesce(p_desde, least(ev.inicio, now() - interval '48 hours'), now() - interval '48 hours'),
                    now() - interval '60 days');
  return jsonb_build_object(
    'servidor', (extract(epoch from now()) * 1000)::bigint,
    'desde',    (extract(epoch from desde) * 1000)::bigint,
    'acceso',   k.tipo,
    'evento', case when ev.id is null then null else jsonb_build_object(
                'id', ev.id, 'nombre', ev.nombre,
                'inicio', (extract(epoch from ev.inicio) * 1000)::bigint,
                'fin', (extract(epoch from ev.fin) * 1000)::bigint) end,
    'bocas', coalesce((select jsonb_agg(jsonb_build_object(
                'br', br, 'mslink', mslink, 'lon', lon, 'lat', lat,
                'prog', progresiva_m, 'progFuente', progresiva_fuente,
                'prof', profundidad_m, 'cota', cota_terreno_m, 'crit', nivel_critico_m,
                'plan', plan, 'ubic', ubicacion, 'mon', monitoreada) order by br)
              from bocas), '[]'::jsonb),
    'mediciones', coalesce((select jsonb_agg(jsonb_build_object(
                'id', id, 't', (extract(epoch from medido_en) * 1000)::bigint, 'br', br,
                'rec', (extract(epoch from recibido_en) * 1000)::bigint,
                'd', distancia_m, 'des', desbordando, 'obs', coalesce(observacion, ''),
                'por', cargado_por, 'origen', origen, 'ronda', ronda,
                'anulada', anulada, 'motivo', anulada_motivo) order by medido_en, br)
              from mediciones where medido_en >= desde), '[]'::jsonb),
    'novedades', coalesce((select jsonb_agg(jsonb_build_object(
                'id', id, 't', (extract(epoch from ocurrido_en) * 1000)::bigint, 'tipo', tipo,
                'br', br, 'caudal', caudal_ls, 'rpm', rpm, 'vol', volumen_m3,
                'txt', coalesce(texto, ''), 'por', cargado_por, 'origen', origen,
                'anulada', anulada, 'motivo', anulada_motivo) order by ocurrido_en)
              from novedades where ocurrido_en >= desde), '[]'::jsonb)
  );
end $$;

revoke execute on function app_datos(text, timestamptz) from public, anon, authenticated;
grant execute on function app_datos(text, timestamptz) to anon, authenticated;
