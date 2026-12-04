-- =====================================================================
-- Foto de una novedad: «Motobomba encendida» lleva la foto del clorinador
-- funcionando, y sin ella la base no la acepta.
-- Se corre después de 03_fotos.sql. No contiene datos. Se puede volver a correr.
--
-- La foto va en la misma tabla «fotos», atada a la novedad en vez de a una
-- medición, y entra junto con la novedad en una sola llamada: o se guardan las
-- dos, o ninguna.
-- La exigencia vale para las claves de carga. Una clave admin (DIRCAS cargando
-- algo de otro día) y las cargas hechas desde el editor SQL no la necesitan.
-- =====================================================================

alter table fotos alter column medicion_id drop not null;
alter table fotos alter column br drop not null;
alter table fotos add column if not exists novedad_id bigint references novedades (id);
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'fotos_de_una_cosa') then
    alter table fotos add constraint fotos_de_una_cosa check (num_nonnulls(medicion_id, novedad_id) = 1);
  end if;
end $$;
create index if not exists fotos_novedad on fotos (novedad_id);

-- Novedades que piden foto. Para sumar otra, agregarla acá y en la app (FOTO_NOV en src/maqueta.html).
create or replace function _novedad_pide_foto(p_tipo text)
returns boolean
language sql immutable as $$ select p_tipo in ('b_encendido') $$;

create or replace function _novedad_con_foto()
returns trigger
language plpgsql as $$
begin
  if _novedad_pide_foto(new.tipo)
     and exists (select 1 from claves where id = new.clave_id and tipo = 'carga')
     and coalesce(current_setting('app.foto_novedad', true), '') <> 'si' then
    raise exception '«Motobomba encendida» se guarda con la foto del clorinador funcionando. Si la app no te la pide, cerrala y abrila de nuevo para que se actualice.';
  end if;
  return new;
end $$;
drop trigger if exists novedades_con_foto on novedades;
create trigger novedades_con_foto before insert on novedades
  for each row execute function _novedad_con_foto();

-- Novedad con su foto, en una sola llamada.
--   p_n: lo mismo que app_cargar_novedad.
--   p_f: {"cliente_id": "uuid", "t": "...", "datos": "<JPEG en base64>", "ancho": 1024, "alto": 768,
--         "gps": {"lat": ..., "lon": ..., "precision": ...}}  (gps puede faltar)
create or replace function app_cargar_novedad_foto(p_clave text, p_por text, p_n jsonb, p_f jsonb)
returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  k claves;
  por text := left(trim(p_por), 80);
  t timestamptz := (p_f ->> 't')::timestamptz;
  r jsonb;
  nid bigint;
  b bytea;
  n integer;
begin
  k := _clave(p_clave, array['carga', 'admin']);
  if t is null then raise exception 'Falta la hora de la foto.'; end if;
  if t > now() + interval '10 minutes' then raise exception 'La hora de la foto está en el futuro.'; end if;
  if (select count(*) from fotos where clave_id = k.id and recibido_en > now() - interval '10 minutes') >= 40 then
    raise exception 'Demasiadas fotos seguidas con esta clave. Esperá unos minutos o avisá a DIRCAS.';
  end if;
  begin
    b := decode(p_f ->> 'datos', 'base64');
  exception when others then
    raise exception 'La foto llegó dañada.';
  end;
  if b is null or octet_length(b) < 1000 then raise exception 'La foto llegó vacía o dañada.'; end if;
  if octet_length(b) > 600000 then raise exception 'La foto es demasiado grande.'; end if;
  if substring(b from 1 for 3) <> '\xffd8ff'::bytea then raise exception 'Sólo se aceptan fotos JPEG.'; end if;

  perform set_config('app.foto_novedad', 'si', true);
  r := app_cargar_novedad(p_clave, p_por, p_n);
  perform set_config('app.foto_novedad', '', true);

  select id into nid from novedades where cliente_id = (p_n ->> 'cliente_id')::uuid;
  insert into fotos (cliente_id, novedad_id, tomada_en, datos, ancho, alto,
                     gps_lat, gps_lon, gps_precision_m, cargado_por, clave_id)
  values ((p_f ->> 'cliente_id')::uuid, nid, t, b,
          (p_f ->> 'ancho')::smallint, (p_f ->> 'alto')::smallint,
          (p_f -> 'gps' ->> 'lat')::double precision, (p_f -> 'gps' ->> 'lon')::double precision,
          (p_f -> 'gps' ->> 'precision')::real, por, k.id)
  on conflict (cliente_id) do nothing;
  get diagnostics n = row_count;
  return r || jsonb_build_object('foto', n = 1);
end $$;

-- app_fotos suma «nov» (la novedad de la foto) y avisa que la base ya tiene esta parte.
create or replace function app_fotos(p_clave text, p_desde timestamptz default null)
returns jsonb
language plpgsql stable security definer set search_path = public, extensions as $$
declare
  desde timestamptz := greatest(coalesce(p_desde, now() - interval '60 days'), now() - interval '60 days');
begin
  perform _clave(p_clave, array['carga', 'visor', 'admin']);
  return jsonb_build_object(
    'fotos', coalesce((select jsonb_agg(jsonb_build_object(
                'id', f.id, 'med', f.medicion_id, 'nov', f.novedad_id, 'br', f.br,
                't', (extract(epoch from f.tomada_en) * 1000)::bigint, 'por', f.cargado_por) order by f.tomada_en)
              from fotos f where f.tomada_en >= desde and not f.anulada), '[]'::jsonb),
    'gps', coalesce((select jsonb_agg(jsonb_build_object(
                'med', m.id, 'a', _metros(m.gps_lat, m.gps_lon, b.lat, b.lon), 'prec', round(m.gps_precision_m)))
              from mediciones m join bocas b using (br)
             where m.medido_en >= desde and m.gps_lat is not null and b.lat is not null), '[]'::jsonb),
    'novedad_foto', true);
end $$;

create or replace function app_foto(p_clave text, p_id bigint)
returns jsonb
language plpgsql stable security definer set search_path = public, extensions as $$
declare f fotos;
begin
  perform _clave(p_clave, array['carga', 'visor', 'admin']);
  select * into f from fotos where id = p_id and not anulada;
  if f.id is null then raise exception 'No existe esa foto.'; end if;
  return jsonb_build_object('id', f.id, 'br', f.br, 'nov', f.novedad_id, 'por', f.cargado_por,
    't', (extract(epoch from f.tomada_en) * 1000)::bigint,
    'datos', translate(encode(f.datos, 'base64'), E'\n', ''));
end $$;

revoke execute on function _novedad_pide_foto(text) from public, anon, authenticated;
revoke execute on function _novedad_con_foto() from public, anon, authenticated;
revoke execute on function app_cargar_novedad_foto(text, text, jsonb, jsonb) from public, anon, authenticated;
revoke execute on function app_fotos(text, timestamptz) from public, anon, authenticated;
revoke execute on function app_foto(text, bigint)       from public, anon, authenticated;
grant execute on function app_cargar_novedad_foto(text, text, jsonb, jsonb) to anon, authenticated;
grant execute on function app_fotos(text, timestamptz) to anon, authenticated;
grant execute on function app_foto(text, bigint)       to anon, authenticated;
