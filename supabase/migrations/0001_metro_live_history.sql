-- Metro Live 5-minute historical toll & WMATA Metro dataset
-- Migrated from Cloudflare Workers KV to Supabase Postgres

CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

CREATE TABLE IF NOT EXISTS public.metrolive_toll_samples (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ts TIMESTAMPTZ NOT NULL,
  date_et DATE NOT NULL,
  hour_et SMALLINT NOT NULL CHECK (hour_et >= 0 AND hour_et <= 23),
  minute_et SMALLINT NOT NULL CHECK (minute_et >= 0 AND minute_et <= 59),
  dow_et SMALLINT NOT NULL CHECK (dow_et >= 0 AND dow_et <= 6),
  corridor_id TEXT NOT NULL,
  direction TEXT NOT NULL,
  price NUMERIC(6,2),
  status TEXT,
  raw_json JSONB,
  CONSTRAINT metrolive_toll_samples_ts_corridor_dir_key UNIQUE (ts, corridor_id, direction)
);

CREATE INDEX IF NOT EXISTS idx_metrolive_toll_corridor_ts
  ON public.metrolive_toll_samples (corridor_id, ts DESC);

CREATE INDEX IF NOT EXISTS idx_metrolive_toll_date_corridor
  ON public.metrolive_toll_samples (date_et, corridor_id);

CREATE INDEX IF NOT EXISTS idx_metrolive_toll_corridor_dow_hour
  ON public.metrolive_toll_samples (corridor_id, dow_et, hour_et);

CREATE INDEX IF NOT EXISTS idx_metrolive_toll_ts_desc
  ON public.metrolive_toll_samples (ts DESC);

CREATE TABLE IF NOT EXISTS public.metrolive_metro_snapshots (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ts TIMESTAMPTZ NOT NULL UNIQUE,
  date_et DATE NOT NULL,
  hour_et SMALLINT NOT NULL CHECK (hour_et >= 0 AND hour_et <= 23),
  active_trains SMALLINT,
  alerts_count SMALLINT,
  lines_json JSONB
);

CREATE INDEX IF NOT EXISTS idx_metrolive_metro_date_ts
  ON public.metrolive_metro_snapshots (date_et, ts DESC);

-- Enable RLS on all exposed tables
ALTER TABLE public.metrolive_toll_samples ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.metrolive_metro_snapshots ENABLE ROW LEVEL SECURITY;

-- Public read-only access for Data API (anon + authenticated)
GRANT SELECT ON public.metrolive_toll_samples TO anon, authenticated;
GRANT SELECT ON public.metrolive_metro_snapshots TO anon, authenticated;

DROP POLICY IF EXISTS "Public read toll samples" ON public.metrolive_toll_samples;
CREATE POLICY "Public read toll samples"
  ON public.metrolive_toll_samples
  FOR SELECT
  TO anon, authenticated
  USING (true);

DROP POLICY IF EXISTS "Public read metro snapshots" ON public.metrolive_metro_snapshots;
CREATE POLICY "Public read metro snapshots"
  ON public.metrolive_metro_snapshots
  FOR SELECT
  TO anon, authenticated
  USING (true);

-- Non-exposed schema for hashed ingest secret
CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS private.metrolive_ingest_config (
  id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  secret_hash TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
REVOKE ALL ON TABLE private.metrolive_ingest_config FROM PUBLIC, anon, authenticated;

-- Secret-verified RPC for 5-minute Cron logger writes (no service_role key needed in Worker)
CREATE OR REPLACE FUNCTION public.record_metrolive_snapshot(
  p_secret TEXT,
  p_ts TIMESTAMPTZ,
  p_date_et DATE,
  p_hour_et SMALLINT,
  p_minute_et SMALLINT,
  p_dow_et SMALLINT,
  p_tolls JSONB,
  p_metro JSONB DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_expected_hash TEXT;
  v_provided_hash TEXT;
  v_tolls_inserted INTEGER := 0;
  v_metro_inserted INTEGER := 0;
BEGIN
  IF p_secret IS NULL OR length(p_secret) < 16 THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE = '42501';
  END IF;

  SELECT secret_hash INTO v_expected_hash
  FROM private.metrolive_ingest_config
  WHERE id = 1;

  v_provided_hash := encode(extensions.digest(p_secret, 'sha256'), 'hex');
  IF v_expected_hash IS NULL OR v_expected_hash <> v_provided_hash THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE = '42501';
  END IF;

  IF p_tolls IS NOT NULL AND jsonb_typeof(p_tolls) = 'array' THEN
    INSERT INTO public.metrolive_toll_samples (
      ts, date_et, hour_et, minute_et, dow_et,
      corridor_id, direction, price, status, raw_json
    )
    SELECT
      p_ts,
      p_date_et,
      p_hour_et,
      p_minute_et,
      p_dow_et,
      (elem->>'corridor_id')::TEXT,
      (elem->>'direction')::TEXT,
      NULLIF(elem->>'price', '')::NUMERIC(6,2),
      NULLIF(elem->>'status', '')::TEXT,
      elem->'raw_json'
    FROM jsonb_array_elements(p_tolls) AS elem
    WHERE elem->>'corridor_id' IS NOT NULL
      AND elem->>'direction' IS NOT NULL
    ON CONFLICT (ts, corridor_id, direction) DO NOTHING;

    GET DIAGNOSTICS v_tolls_inserted = ROW_COUNT;
  END IF;

  IF p_metro IS NOT NULL AND jsonb_typeof(p_metro) = 'object' THEN
    INSERT INTO public.metrolive_metro_snapshots (
      ts, date_et, hour_et, active_trains, alerts_count, lines_json
    )
    VALUES (
      p_ts,
      p_date_et,
      p_hour_et,
      NULLIF(p_metro->>'active_trains', '')::SMALLINT,
      NULLIF(p_metro->>'alerts_count', '')::SMALLINT,
      p_metro->'lines_json'
    )
    ON CONFLICT (ts) DO NOTHING;

    GET DIAGNOSTICS v_metro_inserted = ROW_COUNT;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'tolls_inserted', v_tolls_inserted,
    'metro_inserted', v_metro_inserted
  );
END;
$$;

REVOKE ALL ON FUNCTION public.record_metrolive_snapshot(TEXT, TIMESTAMPTZ, DATE, SMALLINT, SMALLINT, SMALLINT, JSONB, JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.record_metrolive_snapshot(TEXT, TIMESTAMPTZ, DATE, SMALLINT, SMALLINT, SMALLINT, JSONB, JSONB) TO anon, authenticated;

-- Fast aggregate stats function for /api/tolls/history (SECURITY INVOKER, respects RLS)
CREATE OR REPLACE FUNCTION public.get_metrolive_stats()
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'total_snapshots_all_time', COUNT(DISTINCT ts),
    'total_toll_rows', COUNT(*),
    'days_logged', COUNT(DISTINCT date_et),
    'earliest_ts', MIN(ts),
    'latest_ts', MAX(ts)
  )
  FROM public.metrolive_toll_samples;
$$;

REVOKE ALL ON FUNCTION public.get_metrolive_stats() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_metrolive_stats() TO anon, authenticated;


-- Fast 24h history snapshot aggregator for /api/tolls/history & /api/tolls (SECURITY INVOKER, respects RLS)
CREATE OR REPLACE FUNCTION public.get_metrolive_history_24h(
  p_since TIMESTAMPTZ DEFAULT (NOW() - INTERVAL '24 hours')
)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH toll_agg AS (
    SELECT
      ts,
      MAX(CASE WHEN corridor_id = 'i66-inside' AND direction = 'EB' THEN price END) AS i66_in_eb,
      MAX(CASE WHEN corridor_id = 'i66-inside' AND direction = 'WB' THEN price END) AS i66_in_wb,
      MAX(CASE WHEN corridor_id = 'i66-outside' AND direction = 'EB' THEN price END) AS i66_out_eb,
      MAX(CASE WHEN corridor_id = 'i66-outside' AND direction = 'WB' THEN price END) AS i66_out_wb,
      MAX(CASE WHEN corridor_id = 'i495' AND direction = 'NB' THEN price END) AS i495_nb,
      MAX(CASE WHEN corridor_id = 'i495' AND direction = 'SB' THEN price END) AS i495_sb,
      MAX(CASE WHEN corridor_id = 'i395' THEN price END) AS i395_price,
      MAX(CASE WHEN corridor_id = 'i95' THEN price END) AS i95_price,
      COALESCE(MAX(raw_json->>'revDir'), 'REVERSING') AS rev_dir,
      COALESCE(MAX(raw_json->>'source'), 'cron') AS src,
      (ARRAY_AGG(raw_json->'i66InSegments') FILTER (WHERE raw_json ? 'i66InSegments'))[1] AS i66_in_segments
    FROM public.metrolive_toll_samples
    WHERE ts >= p_since
    GROUP BY ts
  ),
  joined AS (
    SELECT
      t.ts,
      t.i66_in_eb,
      t.i66_in_wb,
      t.i66_out_eb,
      t.i66_out_wb,
      t.i495_nb,
      t.i495_sb,
      t.i395_price,
      t.i95_price,
      t.rev_dir,
      t.src,
      t.i66_in_segments,
      m.active_trains,
      m.alerts_count,
      m.lines_json
    FROM toll_agg t
    LEFT JOIN public.metrolive_metro_snapshots m ON m.ts = t.ts
    ORDER BY t.ts ASC
  )
  SELECT COALESCE(
    jsonb_agg(
      jsonb_strip_nulls(
        jsonb_build_object(
          'ts', (EXTRACT(EPOCH FROM ts) * 1000)::BIGINT,
          'i66InEB', i66_in_eb,
          'i66InWB', i66_in_wb,
          'i66OutEB', i66_out_eb,
          'i66OutWB', i66_out_wb,
          'i66InSegments', i66_in_segments,
          'i495NB', i495_nb,
          'i495SB', i495_sb,
          'i395Price', i395_price,
          'i95Price', i95_price,
          'revDir', rev_dir,
          'source', src,
          'metro', CASE
            WHEN active_trains IS NOT NULL THEN jsonb_build_object(
              'totalTrains', active_trains,
              'alertCount', COALESCE(alerts_count, 0),
              'byLine', COALESCE(lines_json->'byLine', '{}'::jsonb),
              'mode', COALESCE(lines_json->>'mode', 'live')
            )
            ELSE NULL
          END
        )
      )
      ORDER BY ts ASC
    ),
    '[]'::jsonb
  )
  FROM joined;
$$;

REVOKE ALL ON FUNCTION public.get_metrolive_history_24h(TIMESTAMPTZ) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_metrolive_history_24h(TIMESTAMPTZ) TO anon, authenticated;
