-- =====================================================================
-- Fotos de las mediciones y ubicación (GPS) en la planilla.
-- Se corre después de 01_esquema.sql y 02_capas.sql. No contiene datos.
-- Se puede volver a correr sin problema.
--
-- Las fotos se guardan dentro de la base (no en un servicio aparte), así
-- quedan detrás de la misma clave que el resto. El celular las achica antes
-- de mandarlas (unos 100 a 200 KB cada una): el plan gratuito (500 MB)
-- alcanza para varios miles.
-- =====================================================================

create table if not exists fotos (
  id              bigint generated always as identity primary key,
  cliente_id      uuid not null unique,               -- lo genera el celular: si reintenta, no se duplica
  medicion_id     bigint not null references mediciones (id),
  br              smallint not null references bocas (br),
  tomada_en       timestamptz not null,
  recibido_en     timestamptz not null default now(),
  datos           bytea not null check (octet_length(datos) between 1000 and 600000),
  ancho           smallint,
  alto            smallint,
  gps_lat         double precision,
  gps_lon         double precision,
  gps_precision_m real,
  cargado_por     text not null check (char_length(cargado_por) between 2 and 80),
  clave_id        smallint references claves (id),
  anulada         boolean not null default false,
  anulada_en      timestamptz,
  anulada_por     text,
  anulada_motivo  text,
  check (not anulada or (anulada_motivo is not null and anulada_por is not null))
);
create index if not exists fotos_medicion on fotos (medicion_id);
create index if not exists fotos_clave_recibido on fotos (clave_id, recibido_en);

drop trigger if exists fotos_sin_borrar on fotos;
create trigger fotos_sin_borrar before update or delete on fotos
  for each row execute function _sin_borrar();

alter table fotos enable row level security;
revoke all on fotos from anon, authenticated;

-- Distancia aproximada en metros entre dos puntos (alcanza para unos pocos kilómetros).
create or replace function _metros(lat1 double precision, lon1 double precision,
                                   lat2 double precision, lon2 double precision)
returns integer
language sql immutable as $$
  select round(sqrt(power((lon2 - lon1) * cos(radians((lat1 + lat2) / 2)) * 111320, 2)
                  + power((lat2 - lat1) * 110574, 2)))::integer
$$;

-- Carga la foto de una medición que ya está en la base.
--   p_f: {"cliente_id": "uuid", "de": "<cliente_id de la medición>", "t": "2026-12-02T19:00:00-03:00",
--         "datos": "<JPEG en base64>", "ancho": 1024, "alto": 768,
--         "gps": {"lat": -32.89, "lon": -68.68, "precision": 12}}
create or replace function app_cargar_foto(p_clave text, p_por text, p_f jsonb)
returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  k claves;
  por text := left(trim(p_por), 80);
  t timestamptz := (p_f ->> 't')::timestamptz;
  m mediciones;
  b bytea;
  n integer;
begin
  k := _clave(p_clave, array['carga', 'admin']);
  if por is null or char_length(por) < 2 then raise exception 'Falta el nombre de quien carga.'; end if;
  if t is null then raise exception 'Falta la hora de la foto.'; end if;
  if t > now() + interval '10 minutes' then raise exception 'La hora de la foto está en el futuro.'; end if;
  if (select count(*) from fotos where clave_id = k.id and recibido_en > now() - interval '10 minutes') >= 40 then
    raise exception 'Demasiadas fotos seguidas con esta clave. Esperá unos minutos o avisá a DIRCAS.';
  end if;
  select * into m from mediciones where cliente_id = (p_f ->> 'de')::uuid;
  if m.id is null then raise exception 'La medición de esta foto no está en la base (¿se rechazó la ronda?).'; end if;
  begin
    b := decode(p_f ->> 'datos', 'base64');
  exception when others then
    raise exception 'La foto llegó dañada.';
  end;
  if b is null or octet_length(b) < 1000 then raise exception 'La foto llegó vacía o dañada.'; end if;
  if octet_length(b) > 600000 then raise exception 'La foto es demasiado grande.'; end if;
  if substring(b from 1 for 3) <> '\xffd8ff'::bytea then raise exception 'Sólo se aceptan fotos JPEG.'; end if;
  insert into fotos (cliente_id, medicion_id, br, tomada_en, datos, ancho, alto,
                     gps_lat, gps_lon, gps_precision_m, cargado_por, clave_id)
  values ((p_f ->> 'cliente_id')::uuid, m.id, m.br, t, b,
          (p_f ->> 'ancho')::smallint, (p_f ->> 'alto')::smallint,
          (p_f -> 'gps' ->> 'lat')::double precision, (p_f -> 'gps' ->> 'lon')::double precision,
          (p_f -> 'gps' ->> 'precision')::real, por, k.id)
  on conflict (cliente_id) do nothing;
  get diagnostics n = row_count;
  return jsonb_build_object('guardada', n = 1);
end $$;

-- Lista de fotos (sin la imagen) y ubicación de cada medición, desde una fecha.
-- La app la pide junto con app_datos. «a» es la distancia en metros entre el
-- celular y la boca al momento de cargar; «prec», la precisión que informó el GPS.
create or replace function app_fotos(p_clave text, p_desde timestamptz default null)
returns jsonb
language plpgsql stable security definer set search_path = public, extensions as $$
declare
  desde timestamptz := greatest(coalesce(p_desde, now() - interval '60 days'), now() - interval '60 days');
begin
  perform _clave(p_clave, array['carga', 'visor', 'admin']);
  return jsonb_build_object(
    'fotos', coalesce((select jsonb_agg(jsonb_build_object(
                'id', f.id, 'med', f.medicion_id, 'br', f.br,
                't', (extract(epoch from f.tomada_en) * 1000)::bigint, 'por', f.cargado_por) order by f.tomada_en)
              from fotos f where f.tomada_en >= desde and not f.anulada), '[]'::jsonb),
    'gps', coalesce((select jsonb_agg(jsonb_build_object(
                'med', m.id, 'a', _metros(m.gps_lat, m.gps_lon, b.lat, b.lon), 'prec', round(m.gps_precision_m)))
              from mediciones m join bocas b using (br)
             where m.medido_en >= desde and m.gps_lat is not null and b.lat is not null), '[]'::jsonb));
end $$;

-- Una foto, en base64, para mostrarla.
create or replace function app_foto(p_clave text, p_id bigint)
returns jsonb
language plpgsql stable security definer set search_path = public, extensions as $$
declare f fotos;
begin
  perform _clave(p_clave, array['carga', 'visor', 'admin']);
  select * into f from fotos where id = p_id and not anulada;
  if f.id is null then raise exception 'No existe esa foto.'; end if;
  return jsonb_build_object('id', f.id, 'br', f.br, 'por', f.cargado_por,
    't', (extract(epoch from f.tomada_en) * 1000)::bigint,
    'datos', translate(encode(f.datos, 'base64'), E'\n', ''));
end $$;

-- La planilla suma dos columnas al final: a cuántos metros de la boca estaba
-- el celular al cargar (si dio permiso de ubicación) y cuántas fotos tiene.
create or replace view planilla with (security_invoker = true) as
select to_char(m.medido_en at time zone 'America/Argentina/Mendoza', 'DD/MM/YYYY') as fecha,
       to_char(m.medido_en at time zone 'America/Argentina/Mendoza', 'HH24:MI')    as hora,
       'BR ' || m.br                                   as boca,
       b.progresiva_m                                  as progresiva_m,
       b.nivel_critico_m                               as nivel_critico_m,
       m.distancia_m                                   as nivel_medido_m,
       m.distancia_m - b.nivel_critico_m               as delta_m,
       b.plan                                          as plan,
       concat_ws(' · ', case when m.desbordando then 'Desbordando' end, m.observacion) as observaciones,
       m.cargado_por, m.origen, e.nombre as evento, m.id,
       _metros(m.gps_lat, m.gps_lon, b.lat, b.lon)      as gps_a_m_de_la_boca,
       (select count(*) from fotos f where f.medicion_id = m.id and not f.anulada) as fotos
  from mediciones m
  join bocas b using (br)
  left join eventos e on e.id = m.evento_id
 where not m.anulada
 order by m.medido_en, b.progresiva_m;
revoke all on planilla from anon, authenticated;

-- Permisos: cerrado todo lo nuevo; abierto sólo lo que usa la app.
revoke execute on function _metros(double precision, double precision, double precision, double precision) from public, anon, authenticated;
revoke execute on function app_cargar_foto(text, text, jsonb) from public, anon, authenticated;
revoke execute on function app_fotos(text, timestamptz)       from public, anon, authenticated;
revoke execute on function app_foto(text, bigint)             from public, anon, authenticated;
grant execute on function app_cargar_foto(text, text, jsonb) to anon, authenticated;
grant execute on function app_fotos(text, timestamptz)       to anon, authenticated;
grant execute on function app_foto(text, bigint)             to anon, authenticated;
