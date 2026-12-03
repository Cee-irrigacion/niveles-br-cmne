-- =====================================================================
-- Pronóstico de lluvia sobre el Gran Mendoza (Open-Meteo), para avisar
-- antes de una tormenta y, con el tiempo, comparar lo pronosticado con
-- los niveles de las bocas.
-- Se corre después de 01 a 04. No contiene datos. Se puede volver a correr.
--
-- Los datos son de Open-Meteo (open-meteo.com), licencia CC BY 4.0: se
-- pueden guardar y mostrar citando la fuente. Es un pronóstico de un
-- modelo de ~10 km: no ve bien las tormentas puntuales.
--
-- Cada hora el recolector (.github/workflows/pronostico.yml) guarda una
-- «corrida»: la lluvia hora por hora de las próximas 48 h en cada punto (hasta 10).
-- Usa una clave de tipo «sensor» (puede ser la misma del recolector de
-- lluvia de AEMSA). Nada se borra: queda el registro de cada pronóstico.
-- =====================================================================

alter table claves drop constraint if exists claves_tipo_check;
alter table claves add constraint claves_tipo_check check (tipo in ('carga', 'visor', 'admin', 'sensor'));

create table if not exists pronostico (
  id          bigint generated always as identity primary key,
  corrida     timestamptz not null,                 -- cuándo se bajó el pronóstico
  fuente      text not null default 'Open-Meteo',
  punto       text not null check (char_length(punto) between 2 and 60),
  lat         double precision not null,
  lon         double precision not null,
  inicio      timestamptz not null,                 -- hora de mm[1]
  mm          numeric(5,1)[] not null,              -- lluvia de cada hora, en mm
  prob        smallint[],                           -- probabilidad de lluvia de cada hora, en %
  unique (corrida, punto)
);
create index if not exists pronostico_corrida on pronostico (corrida);
alter table pronostico enable row level security;
revoke all on pronostico from anon, authenticated;

-- Carga una corrida.
--   p_puntos: [{"punto": "Guaymallén", "lat": -32.89, "lon": -68.74,
--               "inicio": 1796310000 (segundos), "mm": [0, 0.4, ...], "prob": [5, 20, ...]}, ...]
-- Si ya hay una corrida en el mismo minuto, no se repite.
create or replace function app_cargar_pronostico(p_clave text, p_puntos jsonb, p_fuente text default 'Open-Meteo')
returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  x jsonb;
  c timestamptz := date_trunc('minute', now());
  ini timestamptz;
  mm numeric(5,1)[];
  pr smallint[];
  nuevas integer := 0;
  n integer;
begin
  perform _clave(p_clave, array['sensor', 'admin']);
  if jsonb_typeof(p_puntos) is distinct from 'array' then raise exception 'Se esperaba una lista de puntos.'; end if;
  if jsonb_array_length(p_puntos) > 10 then raise exception 'Demasiados puntos.'; end if;
  for x in select * from jsonb_array_elements(p_puntos) loop
    if jsonb_typeof(x -> 'mm') is distinct from 'array' or jsonb_array_length(x -> 'mm') = 0 or jsonb_array_length(x -> 'mm') > 96 then
      raise exception 'Punto %: la lluvia tiene que ser una lista de 1 a 96 horas.', x ->> 'punto';
    end if;
    ini := to_timestamp((x ->> 'inicio')::double precision);
    if ini < now() - interval '1 day' or ini > now() + interval '1 day' then
      raise exception 'Punto %: la hora de inicio está corrida.', x ->> 'punto';
    end if;
    select array_agg(least(greatest(coalesce((v #>> '{}')::numeric, 0), 0), 999) order by i) into mm
      from jsonb_array_elements(x -> 'mm') with ordinality as a(v, i);
    pr := null;
    if jsonb_typeof(x -> 'prob') = 'array' then
      select array_agg(case when jsonb_typeof(v) = 'number' then least(greatest((v #>> '{}')::numeric, 0), 100)::smallint end order by i) into pr
        from jsonb_array_elements(x -> 'prob') with ordinality as a(v, i);
    end if;
    insert into pronostico (corrida, fuente, punto, lat, lon, inicio, mm, prob)
    values (c, left(coalesce(nullif(trim(p_fuente), ''), 'Open-Meteo'), 40), left(trim(x ->> 'punto'), 60),
            (x ->> 'lat')::double precision, (x ->> 'lon')::double precision, ini, mm, pr)
    on conflict (corrida, punto) do nothing;
    get diagnostics n = row_count;
    nuevas := nuevas + n;
  end loop;
  return jsonb_build_object('guardados', nuevas, 'corrida', c);
end $$;

-- La última corrida (o la última antes de p_hasta, para repasar un evento).
create or replace function app_pronostico(p_clave text, p_hasta timestamptz default null)
returns jsonb
language plpgsql stable security definer set search_path = public, extensions as $$
declare c timestamptz;
begin
  perform _clave(p_clave, array['carga', 'visor', 'admin']);
  select max(corrida) into c from pronostico where corrida <= coalesce(p_hasta, now() + interval '1 minute');
  if c is null then return null; end if;
  return jsonb_build_object(
    'fuente', (select min(fuente) from pronostico where corrida = c),
    't', (extract(epoch from c) * 1000)::bigint,
    'puntos', (select jsonb_agg(jsonb_build_object(
                 'punto', punto, 'lat', lat, 'lon', lon,
                 't0', (extract(epoch from inicio) * 1000)::bigint, 'mm', to_jsonb(mm), 'prob', to_jsonb(prob)) order by punto)
               from pronostico where corrida = c));
end $$;

revoke execute on function app_cargar_pronostico(text, jsonb, text) from public, anon, authenticated;
revoke execute on function app_pronostico(text, timestamptz) from public, anon, authenticated;
grant execute on function app_cargar_pronostico(text, jsonb, text) to anon, authenticated;
grant execute on function app_pronostico(text, timestamptz) to anon, authenticated;
