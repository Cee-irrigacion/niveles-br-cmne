-- =====================================================================
-- Datos de la Dirección de Contingencias Climáticas (DCC, Gobierno de Mendoza),
-- de agrometeo.mendoza.gov.ar:
--   1. Lluvia en sus estaciones, del feed público todas_instantaneas.json (el propio
--      sitio lo ofrece «para consumo externo»). Son las mismas estaciones que muestra AEMSA.
--   2. El pronóstico oficial de 5 días (texto del meteorólogo, máxima, mínima, alerta).
-- Los carga el recolector (herramientas/contingencias.mjs) con la clave de tipo «sensor».
-- Se corre después de 04_lluvia.sql. No contiene datos. Se puede volver a correr.
--
-- El campo «precipitacion» de la DCC no dice qué mide: según el equipo de la estación es
-- lo acumulado en la hora (se reinicia cada hora) o lo de ese registro. Se guarda tal cual
-- y la app no lo muestra hasta compararlo con AEMSA en una tormenta.
-- =====================================================================

create table if not exists lluvia_dcc (
  id                bigint generated always as identity primary key,
  estacion_id       smallint not null,                  -- número de estación de la DCC
  estacion          text not null check (char_length(estacion) between 2 and 60),
  leido_en          timestamptz not null,               -- hora del registro según la DCC
  recibido_en       timestamptz not null default now(),
  precipitacion_mm  numeric(6,2) check (precipitacion_mm >= 0),
  lat               double precision,
  lon               double precision,
  unique (estacion_id, leido_en)
);
create index if not exists lluvia_dcc_hora on lluvia_dcc (leido_en);
alter table lluvia_dcc enable row level security;
revoke all on lluvia_dcc from anon, authenticated;

create table if not exists pronostico_oficial (
  id          bigint generated always as identity primary key,
  dcc_id      integer not null,                         -- id del día en el sitio de la DCC
  fecha       date not null,
  texto       text not null check (char_length(texto) <= 2000),
  maxima      numeric(4,1),
  minima      numeric(4,1),
  alerta      smallint,
  cielo       text check (char_length(cielo) <= 60),
  huella      text not null,                            -- para no guardar dos veces la misma versión
  bajado_en   timestamptz not null default now(),
  unique (dcc_id, huella)
);
create index if not exists pronostico_oficial_fecha on pronostico_oficial (fecha, bajado_en desc);
alter table pronostico_oficial enable row level security;
revoke all on pronostico_oficial from anon, authenticated;

-- Número con signo (temperaturas): acepta 26, "26", "-2,5" y vacío. _num_aemsa deja los negativos en 0.
create or replace function _num_signo(v jsonb) returns numeric
language sql immutable as $$
  select case
    when v is null or jsonb_typeof(v) = 'null' then null
    when jsonb_typeof(v) = 'number' then (v #>> '{}')::numeric
    when trim(v #>> '{}') ~ '^-?[0-9]+([.,][0-9]+)?$' then replace(trim(v #>> '{}'), ',', '.')::numeric
    else null end
$$;

-- Lecturas de las estaciones elegidas, ya filtradas por el recolector:
--   p_lecturas: [{"id": 16, "nombre": "Las Violetas", "t": "2026-12-04 10:59:00", "mm": "0", "lat": -32.83, "lon": -68.60}, ...]
--   t: hora de Mendoza, como la da la DCC (fechaIngles). Las repetidas se ignoran.
create or replace function app_cargar_lluvia_dcc(p_clave text, p_lecturas jsonb)
returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  x jsonb;
  t timestamptz;
  nuevas integer := 0;
  n integer;
begin
  perform _clave(p_clave, array['sensor', 'admin']);
  if jsonb_typeof(p_lecturas) is distinct from 'array' then raise exception 'Se esperaba una lista de lecturas.'; end if;
  if jsonb_array_length(p_lecturas) > 500 then raise exception 'Demasiadas lecturas juntas.'; end if;
  for x in select * from jsonb_array_elements(p_lecturas) loop
    begin
      t := to_timestamp(x ->> 't', 'YYYY-MM-DD HH24:MI:SS')::timestamp at time zone 'America/Argentina/Mendoza';
    exception when others then t := null;
    end;
    continue when t is null or t > now() + interval '15 minutes' or t < now() - interval '3 days'
              or (x ->> 'id') !~ '^[0-9]{1,4}$' or char_length(trim(coalesce(x ->> 'nombre', ''))) < 2;
    insert into lluvia_dcc (estacion_id, estacion, leido_en, precipitacion_mm, lat, lon)
    values ((x ->> 'id')::smallint, left(trim(x ->> 'nombre'), 60), t, _num_aemsa(x -> 'mm'),
            (x ->> 'lat')::double precision, (x ->> 'lon')::double precision)
    on conflict (estacion_id, leido_en) do nothing;
    get diagnostics n = row_count;
    nuevas := nuevas + n;
  end loop;
  return jsonb_build_object('guardadas', nuevas);
end $$;

-- Pronóstico oficial tal como lo da la DCC (api/pronostico.php):
--   p_dias: [{"id": 8830, "fecha": "2026-12-04", "pronostico": "...", "maxima": 26, "minima": 15,
--             "alerta": 0, "imagenNombre": "Parcial Nublado"}, ...]
-- Si el meteorólogo cambia el texto de un día, se guarda la versión nueva (las viejas quedan).
create or replace function app_cargar_pronostico_oficial(p_clave text, p_dias jsonb)
returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  x jsonb;
  f date;
  tx text;
  h text;
  nuevas integer := 0;
  n integer;
begin
  perform _clave(p_clave, array['sensor', 'admin']);
  if jsonb_typeof(p_dias) is distinct from 'array' then raise exception 'Se esperaba una lista de días.'; end if;
  if jsonb_array_length(p_dias) > 15 then raise exception 'Demasiados días juntos.'; end if;
  for x in select * from jsonb_array_elements(p_dias) loop
    begin f := (x ->> 'fecha')::date; exception when others then f := null; end;
    tx := left(trim(coalesce(x ->> 'pronostico', '')), 2000);
    continue when f is null or tx = '' or (x ->> 'id') !~ '^[0-9]{1,9}$'
              or f < current_date - 2 or f > current_date + 15;
    h := md5(concat_ws('|', tx, x ->> 'maxima', x ->> 'minima', x ->> 'alerta', x ->> 'imagenNombre'));
    insert into pronostico_oficial (dcc_id, fecha, texto, maxima, minima, alerta, cielo, huella)
    values ((x ->> 'id')::integer, f, tx, _num_signo(x -> 'maxima'), _num_signo(x -> 'minima'),
            case when (x ->> 'alerta') ~ '^[0-9]{1,3}$' then (x ->> 'alerta')::smallint end,
            nullif(left(trim(coalesce(x ->> 'imagenNombre', '')), 60), ''), h)
    on conflict (dcc_id, huella) do nothing;
    get diagnostics n = row_count;
    nuevas := nuevas + n;
  end loop;
  return jsonb_build_object('guardados', nuevas);
end $$;

-- Para la app: la última versión de cada día, desde hoy (hora de Mendoza), bajada en las últimas 48 h.
create or replace function app_pronostico_oficial(p_clave text)
returns jsonb
language plpgsql stable security definer set search_path = public, extensions as $$
declare hoy date := (now() at time zone 'America/Argentina/Mendoza')::date;
begin
  perform _clave(p_clave, array['carga', 'visor', 'admin']);
  return (select case when count(*) = 0 then null else jsonb_build_object(
            'fuente', 'Dirección de Contingencias Climáticas, Gobierno de Mendoza',
            't', (extract(epoch from max(d.bajado_en)) * 1000)::bigint,
            'dias', jsonb_agg(jsonb_build_object('fecha', d.fecha, 'texto', d.texto, 'max', d.maxima, 'min', d.minima,
                                                 'alerta', d.alerta, 'cielo', d.cielo) order by d.fecha)) end
            from (select distinct on (fecha) * from pronostico_oficial
                   where fecha >= hoy and bajado_en > now() - interval '48 hours'
                   order by fecha, bajado_en desc) d);
end $$;

revoke execute on function _num_signo(jsonb) from public, anon, authenticated;
revoke execute on function app_cargar_lluvia_dcc(text, jsonb) from public, anon, authenticated;
revoke execute on function app_cargar_pronostico_oficial(text, jsonb) from public, anon, authenticated;
revoke execute on function app_pronostico_oficial(text) from public, anon, authenticated;
grant execute on function app_cargar_lluvia_dcc(text, jsonb) to anon, authenticated;
grant execute on function app_cargar_pronostico_oficial(text, jsonb) to anon, authenticated;
grant execute on function app_pronostico_oficial(text) to anon, authenticated;
