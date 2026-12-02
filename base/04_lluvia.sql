-- =====================================================================
-- Lluvia en estaciones meteorológicas de AEMSA, para ver cuánto llovió
-- en cada evento y compararlo con los niveles de las bocas.
-- Se corre después de 01, 02 y 03. No contiene datos. Se puede volver a correr.
--
-- IMPORTANTE: los datos son de AEMSA y de la Dirección de Contingencias
-- Climáticas. Sus términos de uso no permiten guardarlos ni reutilizarlos
-- sin autorización expresa de ellos. El recolector (.github/workflows/lluvia.yml)
-- está apagado hasta que se active la variable AEMSA_AUTORIZADO del repositorio.
--
-- Las lecturas las carga el recolector con una clave de tipo «sensor», que
-- sólo sirve para eso (no entra a la app):
--   select crear_clave('sensor', 'Recolector de lluvia AEMSA');
-- =====================================================================

-- Nuevo tipo de clave: «sensor».
alter table claves drop constraint if exists claves_tipo_check;
alter table claves add constraint claves_tipo_check check (tipo in ('carga', 'visor', 'admin', 'sensor'));

create table if not exists lluvia (
  id                bigint generated always as identity primary key,
  estacion          text not null check (char_length(estacion) between 2 and 60),
  leido_en          timestamptz not null,               -- hora de la lectura según AEMSA
  recibido_en       timestamptz not null default now(),
  acumulado_dia_mm  numeric(6,2) check (acumulado_dia_mm >= 0),   -- se reinicia una vez por día
  intensidad_mm_h   numeric(6,2) check (intensidad_mm_h >= 0),
  lat               double precision,
  lon               double precision,
  unique (estacion, leido_en)
);
create index if not exists lluvia_hora on lluvia (leido_en);
alter table lluvia enable row level security;
revoke all on lluvia from anon, authenticated;

-- Número de la planilla de AEMSA: acepta 1.75, "1,75" y vacío (sin dato). Un negativo queda en 0.
create or replace function _num_aemsa(v jsonb) returns numeric
language sql immutable as $$
  select case when r < 0 then 0 else r end from (select case
    when v is null or jsonb_typeof(v) = 'null' then null
    when jsonb_typeof(v) = 'number' then (v #>> '{}')::numeric
    when trim(v #>> '{}') ~ '^-?[0-9]+([.,][0-9]+)?$' then replace(trim(v #>> '{}'), ',', '.')::numeric
    else null end as r) s
$$;

-- Carga lecturas tal como vienen de AEMSA (sólo las estaciones elegidas).
--   p_lecturas: [{"Estación": "Russell", "Leído": "02/12/2026 12:55", "Acumulado Dia": 2,
--                 "Intensidad Lluvia (mm/h)": 0, "Coordenadas": [-33.0, -68.7]}, ...]
-- Las repetidas (misma estación y hora) se ignoran.
create or replace function app_cargar_lluvia(p_clave text, p_lecturas jsonb)
returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  x jsonb;
  t timestamptz;
  est text;
  nuevas integer := 0;
  n integer;
begin
  perform _clave(p_clave, array['sensor', 'admin']);
  if jsonb_typeof(p_lecturas) is distinct from 'array' then raise exception 'Se esperaba una lista de lecturas.'; end if;
  if jsonb_array_length(p_lecturas) > 100 then raise exception 'Demasiadas lecturas juntas.'; end if;
  for x in select * from jsonb_array_elements(p_lecturas) loop
    est := left(trim(x ->> 'Estación'), 60);
    begin
      t := to_timestamp(x ->> 'Leído', 'DD/MM/YYYY HH24:MI')::timestamp at time zone 'America/Argentina/Mendoza';
    exception when others then t := null;
    end;
    -- Lectura sin hora, sin nombre, o con la hora corrida: se saltea.
    continue when est is null or char_length(est) < 2 or t is null
              or t > now() + interval '15 minutes' or t < now() - interval '3 days';
    insert into lluvia (estacion, leido_en, acumulado_dia_mm, intensidad_mm_h, lat, lon)
    values (est, t,
            _num_aemsa(x -> 'Acumulado Dia'),
            _num_aemsa(x -> 'Intensidad Lluvia (mm/h)'),
            (x -> 'Coordenadas' ->> 0)::double precision, (x -> 'Coordenadas' ->> 1)::double precision)
    on conflict (estacion, leido_en) do nothing;
    get diagnostics n = row_count;
    nuevas := nuevas + n;
  end loop;
  return jsonb_build_object('guardadas', nuevas);
end $$;

-- Lecturas para la app: por defecto, las del último evento (desde 6 h antes de
-- que empiece hasta 3 h después de que termine). Nunca más de 3 días seguidos.
create or replace function app_lluvia(p_clave text, p_desde timestamptz default null, p_hasta timestamptz default null)
returns jsonb
language plpgsql stable security definer set search_path = public, extensions as $$
declare
  ev eventos;
  desde timestamptz;
  hasta timestamptz;
begin
  perform _clave(p_clave, array['carga', 'visor', 'admin']);
  select * into ev from eventos order by (fin is null) desc, inicio desc limit 1;
  hasta := coalesce(p_hasta, ev.fin + interval '3 hours', now());
  desde := coalesce(p_desde, ev.inicio - interval '6 hours', now() - interval '24 hours');
  desde := greatest(desde, hasta - interval '3 days');
  return jsonb_build_object(
    'fuente', 'AEMSA',
    'estaciones', coalesce((select jsonb_agg(jsonb_build_object('nombre', estacion, 'lat', lat, 'lon', lon) order by estacion)
                 from (select distinct on (estacion) estacion, lat, lon from lluvia
                        where leido_en between desde and hasta order by estacion, leido_en desc) e), '[]'::jsonb),
    'lecturas', coalesce((select jsonb_agg(jsonb_build_object(
                 'est', estacion, 't', (extract(epoch from leido_en) * 1000)::bigint,
                 'dia', acumulado_dia_mm, 'int', intensidad_mm_h) order by leido_en)
                 from lluvia where leido_en between desde and hasta), '[]'::jsonb));
end $$;

revoke execute on function _num_aemsa(jsonb) from public, anon, authenticated;
revoke execute on function app_cargar_lluvia(text, jsonb) from public, anon, authenticated;
revoke execute on function app_lluvia(text, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function app_cargar_lluvia(text, jsonb) to anon, authenticated;
grant execute on function app_lluvia(text, timestamptz, timestamptz) to anon, authenticated;
