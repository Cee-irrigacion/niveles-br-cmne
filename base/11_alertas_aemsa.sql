-- =====================================================================
-- Niveles en bocas de registro · Alertas de tormenta y viento de AEMSA. 12/12/2026.
--
-- Pedido del jefe de César (formulario de correcciones, 05/12/2026), con OK de César del 12/12: vincular la app con
-- las alertas amarillas, naranjas o rojas que AEMSA publica cada día en aemsa.com.ar/alertas-de-tormenta-y-viento.
-- El recolector (herramientas/alertas_aemsa.mjs, en .github/workflows/pronostico.yml, una vez por hora) lee la
-- página y guarda cada día tal como está. La app decide si la alerta toca la zona de la colectora (Logica.alertaAemsa).
-- Como con la lluvia de las estaciones, son datos de AEMSA: el recolector sólo corre con AEMSA_AUTORIZADO = si.
--
-- Cómo se usa: Supabase → SQL Editor → pegar este archivo entero → Run. Se puede correr de nuevo.
-- =====================================================================

create table if not exists alertas_aemsa (
  id          bigint generated always as identity primary key,
  fecha       date not null,
  nivel       text check (nivel in ('amarilla', 'naranja', 'roja')),   -- el más alto que nombra el texto; null: sin alerta
  tormentas   text check (char_length(tormentas) <= 40),               -- «Moderado», «Fuerte»… si la página lo da
  vientos     text check (char_length(vientos) <= 40),
  areas       jsonb not null default '[]'::jsonb,                      -- departamentos afectados, si la página los da
  texto       text not null check (char_length(texto) <= 4000),        -- el texto del meteorólogo, con la hora de emisión
  huella      text not null,                                           -- para no guardar dos veces la misma versión
  bajado_en   timestamptz not null default now(),
  unique (fecha, huella)
);
create index if not exists alertas_aemsa_fecha on alertas_aemsa (fecha, bajado_en desc);
alter table alertas_aemsa enable row level security;
revoke all on alertas_aemsa from anon, authenticated;

-- p_dias: [{"fecha": "2026-12-08", "nivel": "naranja", "tormentas": "Moderado", "vientos": "Moderado",
--           "areas": ["Godoy Cruz", ...], "texto": "Hora de emisión: 6:50. ..."}, ...]
-- Si AEMSA cambia el texto de un día (otra emisión), se guarda la versión nueva; las viejas quedan.
create or replace function app_cargar_alertas_aemsa(p_clave text, p_dias jsonb)
returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  x jsonb;
  f date;
  tx text;
  nv text;
  ar jsonb;
  nuevas integer := 0;
  n integer;
begin
  perform _clave(p_clave, array['sensor', 'admin']);
  if jsonb_typeof(p_dias) is distinct from 'array' then raise exception 'Se esperaba una lista de días.'; end if;
  if jsonb_array_length(p_dias) > 15 then raise exception 'Demasiados días juntos.'; end if;
  for x in select * from jsonb_array_elements(p_dias) loop
    begin f := (x ->> 'fecha')::date; exception when others then f := null; end;
    tx := left(trim(coalesce(x ->> 'texto', '')), 4000);
    nv := lower(nullif(trim(coalesce(x ->> 'nivel', '')), ''));
    ar := case when jsonb_typeof(x -> 'areas') = 'array' then x -> 'areas' else '[]'::jsonb end;
    continue when f is null or tx = '' or f < current_date - 10 or f > current_date + 3
              or (nv is not null and nv not in ('amarilla', 'naranja', 'roja')) or jsonb_array_length(ar) > 40;
    insert into alertas_aemsa (fecha, nivel, tormentas, vientos, areas, texto, huella)
    values (f, nv, nullif(left(trim(coalesce(x ->> 'tormentas', '')), 40), ''), nullif(left(trim(coalesce(x ->> 'vientos', '')), 40), ''),
            ar, tx, md5(concat_ws('|', tx, nv, x ->> 'tormentas', x ->> 'vientos', ar::text)))
    on conflict (fecha, huella) do nothing;
    get diagnostics n = row_count;
    nuevas := nuevas + n;
  end loop;
  return jsonb_build_object('guardadas', nuevas);
end $$;

-- Para la app: la última versión de cada día de los últimos 7 días (hora de Mendoza).
create or replace function app_alertas_aemsa(p_clave text)
returns jsonb
language plpgsql stable security definer set search_path = public, extensions as $$
declare hoy date := (now() at time zone 'America/Argentina/Mendoza')::date;
begin
  perform _clave(p_clave, array['carga', 'visor', 'admin']);
  return (select case when count(*) = 0 then null else jsonb_build_object(
            'fuente', 'AEMSA, alertas de tormenta y viento',
            't', (extract(epoch from max(d.bajado_en)) * 1000)::bigint,
            'dias', jsonb_agg(jsonb_build_object('fecha', d.fecha, 'nivel', d.nivel, 'tormentas', d.tormentas,
                                                 'vientos', d.vientos, 'areas', d.areas, 'texto', d.texto) order by d.fecha desc)) end
            from (select distinct on (fecha) * from alertas_aemsa
                   where fecha between hoy - 6 and hoy + 1
                   order by fecha, bajado_en desc) d);
end $$;

revoke execute on function app_cargar_alertas_aemsa(text, jsonb) from public, anon, authenticated;
revoke execute on function app_alertas_aemsa(text) from public, anon, authenticated;
grant execute on function app_cargar_alertas_aemsa(text, jsonb) to anon, authenticated;
grant execute on function app_alertas_aemsa(text) to anon, authenticated;
