-- =====================================================================
-- Modelo lluvia → bocas (fase 1): qué les puede pasar a las bocas con la
-- lluvia pronosticada. Se corre después de 01 a 05. No contiene datos.
-- Se puede volver a correr.
--
-- Dos partes:
--  1. modelo_respuesta: la tabla que sale del modelo hidráulico de toda
--     la cuenca (cuánto sube cada boca si llueve X mm en una zona). Tiene
--     resultados de la geometría de AySAM: se carga aparte, desde el
--     archivo privado privado/06b_modelo_datos.sql, en el SQL Editor.
--  2. pronostico_miembros: el último pronóstico por conjuntos (ECMWF, GFS,
--     ICON, GEM: unas 140 lluvias posibles), que baja el recolector cada
--     hora. Se guarda sólo el último (se pisa): para el registro está la
--     tabla pronostico.
-- La app combina las dos y calcula, para cada boca, la probabilidad de
-- llegar al crítico en las próximas 48 horas.
-- =====================================================================

create table if not exists modelo_respuesta (
  id        bigint generated always as identity primary key,
  creado    timestamptz not null default now(),
  version   text not null check (char_length(version) between 1 and 40),
  nota      text,
  tabla     jsonb not null
);
alter table modelo_respuesta enable row level security;
revoke all on modelo_respuesta from anon, authenticated;

create table if not exists pronostico_miembros (
  punto     text primary key check (char_length(punto) between 2 and 60),
  corrida   timestamptz not null,
  inicio    timestamptz not null,          -- hora del primer valor de cada miembro
  modelos   jsonb not null                  -- {"ecmwf_ifs025": [[mm, mm, ...], ...], ...}
);
alter table pronostico_miembros enable row level security;
revoke all on pronostico_miembros from anon, authenticated;

-- Carga del pronóstico por conjuntos (recolector, clave de sensor).
--   p_puntos: [{"punto": "Guaymallén", "inicio": 1796310000 (segundos),
--               "modelos": {"ecmwf_ifs025": [[0, 0.4, ...], ...], ...}}, ...]
create or replace function app_cargar_miembros(p_clave text, p_puntos jsonb)
returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  x jsonb; m record; ini timestamptz; n integer := 0;
  c timestamptz := date_trunc('minute', now());
begin
  perform _clave(p_clave, array['sensor', 'admin']);
  if jsonb_typeof(p_puntos) is distinct from 'array' or jsonb_array_length(p_puntos) > 6 then
    raise exception 'Se esperaba una lista de hasta 6 puntos.';
  end if;
  for x in select * from jsonb_array_elements(p_puntos) loop
    if jsonb_typeof(x -> 'modelos') is distinct from 'object' then raise exception 'Punto %: faltan los modelos.', x ->> 'punto'; end if;
    if octet_length((x -> 'modelos')::text) > 400000 then raise exception 'Punto %: demasiados datos.', x ->> 'punto'; end if;
    for m in select key, value from jsonb_each(x -> 'modelos') loop
      if jsonb_typeof(m.value) is distinct from 'array' or jsonb_array_length(m.value) > 60
         or exists (select 1 from jsonb_array_elements(m.value) e where jsonb_typeof(e) <> 'array' or jsonb_array_length(e) > 96) then
        raise exception 'Punto %, modelo %: se esperaban hasta 60 miembros de hasta 96 horas.', x ->> 'punto', m.key;
      end if;
    end loop;
    ini := to_timestamp((x ->> 'inicio')::double precision);
    if ini < now() - interval '1 day' or ini > now() + interval '1 day' then
      raise exception 'Punto %: la hora de inicio está corrida.', x ->> 'punto';
    end if;
    insert into pronostico_miembros (punto, corrida, inicio, modelos)
    values (left(trim(x ->> 'punto'), 60), c, ini, x -> 'modelos')
    on conflict (punto) do update set corrida = excluded.corrida, inicio = excluded.inicio, modelos = excluded.modelos;
    n := n + 1;
  end loop;
  return jsonb_build_object('guardados', n, 'corrida', c);
end $$;

-- Para la app. Devuelve la tabla sólo si cambió de versión y los miembros sólo si
-- hay una corrida más nueva que la que ya tiene el celular (son ~300 kB).
create or replace function app_modelo(p_clave text, p_version text default null, p_corrida timestamptz default null)
returns jsonb
language plpgsql stable security definer set search_path = public, extensions as $$
declare r modelo_respuesta; c timestamptz;
begin
  perform _clave(p_clave, array['carga', 'visor', 'admin']);
  select * into r from modelo_respuesta order by creado desc, id desc limit 1;
  if r.id is null then return null; end if;
  select max(corrida) into c from pronostico_miembros;
  return jsonb_build_object(
    'version', r.version, 'creado', (extract(epoch from r.creado) * 1000)::bigint, 'nota', r.nota,
    'tabla', case when p_version is distinct from r.version then r.tabla end,
    'corrida', (extract(epoch from c) * 1000)::bigint,
    'miembros', case when c is not null and (p_corrida is null or c > p_corrida) then
      (select jsonb_agg(jsonb_build_object('punto', punto, 't0', (extract(epoch from inicio) * 1000)::bigint, 'modelos', modelos) order by punto)
         from pronostico_miembros) end);
end $$;

revoke execute on function app_cargar_miembros(text, jsonb) from public, anon, authenticated;
revoke execute on function app_modelo(text, text, timestamptz) from public, anon, authenticated;
grant execute on function app_cargar_miembros(text, jsonb) to anon, authenticated;
grant execute on function app_modelo(text, text, timestamptz) to anon, authenticated;
