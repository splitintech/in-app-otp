import type { OtpChallengeKey, OtpChallengeRecord, OtpChallengeStore } from "../core/types";

type DatabaseResult = { data: unknown; error: unknown };

type SupabaseQuery = {
  eq(column: string, value: unknown): SupabaseQuery;
  maybeSingle(): PromiseLike<DatabaseResult>;
};

export type SupabaseOtpClient = {
  // PostgREST's selected row type depends on the consumer's schema and query string.
  from(table: string): { select(columns?: string): unknown };
  rpc(name: string, args: Record<string, unknown>): PromiseLike<DatabaseResult>;
};

export type SupabaseOtpChallengeStoreOptions = {
  client: SupabaseOtpClient;
  table?: string;
};

function toDb(challenge: OtpChallengeRecord) {
  return {
    id: challenge.id,
    tenant_id: challenge.tenantId,
    purpose: challenge.purpose,
    subject_type: challenge.subjectType,
    subject_id: challenge.subjectId,
    viewer_user_id: challenge.viewerUserId,
    verifier_user_id: challenge.verifierUserId,
    code_hash: challenge.codeHash,
    status: challenge.status,
    attempt_count: challenge.attemptCount,
    max_attempts: challenge.maxAttempts,
    expires_at: challenge.expiresAt.toISOString(),
    verified_at: challenge.verifiedAt?.toISOString() ?? null,
    cancelled_at: challenge.cancelledAt?.toISOString() ?? null,
    created_at: challenge.createdAt.toISOString(),
    updated_at: challenge.updatedAt.toISOString(),
    metadata: challenge.metadata,
  };
}

function fromDb(row: any): OtpChallengeRecord {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    purpose: String(row.purpose),
    subjectType: String(row.subject_type),
    subjectId: String(row.subject_id),
    viewerUserId: String(row.viewer_user_id),
    verifierUserId: String(row.verifier_user_id),
    codeHash: String(row.code_hash),
    status: row.status,
    attemptCount: Number(row.attempt_count ?? 0),
    maxAttempts: Number(row.max_attempts ?? 5),
    expiresAt: new Date(row.expires_at),
    verifiedAt: row.verified_at ? new Date(row.verified_at) : null,
    cancelledAt: row.cancelled_at ? new Date(row.cancelled_at) : null,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
    metadata: row.metadata ?? {},
  };
}

function querySubject(query: SupabaseQuery, key: OtpChallengeKey) {
  return query
    .eq("tenant_id", key.tenantId)
    .eq("purpose", key.purpose)
    .eq("subject_type", key.subjectType)
    .eq("subject_id", key.subjectId);
}

async function unwrap(result: PromiseLike<DatabaseResult>): Promise<unknown> {
  const { data, error } = await result;
  if (error) {
    const message = typeof error === "object" && error && "message" in error ? String(error.message) : String(error);
    throw new Error(message);
  }
  return data;
}

export class SupabaseOtpChallengeStore implements OtpChallengeStore {
  private readonly client: SupabaseOtpClient;
  private readonly table: string;

  constructor(options: SupabaseOtpChallengeStoreOptions) {
    this.client = options.client;
    this.table = options.table ?? "in_app_otp_challenges";
  }

  async upsertActiveChallenge(challenge: OtpChallengeRecord): Promise<OtpChallengeRecord> {
    const saved = await unwrap(this.client.rpc("in_app_otp_replace", {
      p_table: `public."${this.table.replaceAll('"', '""')}"`,
      p_challenge: toDb(challenge),
    }));
    if (!saved) throw new Error("Supabase OTP insert returned no row");
    return fromDb(saved);
  }

  async findById(challengeId: string): Promise<OtpChallengeRecord | null> {
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(challengeId)) return null;
    const data = await unwrap(this.selectRows().eq("id", challengeId).maybeSingle());
    return data ? fromDb(data) : null;
  }

  async findActiveBySubject(key: OtpChallengeKey): Promise<OtpChallengeRecord | null> {
    const data = await unwrap(querySubject(this.selectRows(), key).eq("status", "active").maybeSingle());
    return data ? fromDb(data) : null;
  }

  private selectRows(): SupabaseQuery {
    return this.client.from(this.table).select("*") as SupabaseQuery;
  }

  incrementAttemptsAndMaybeLock(challengeId: string, _maxAttempts: number, now: Date): Promise<OtpChallengeRecord | null> {
    return this.transitionOne("attempt", challengeId, now);
  }

  markVerified(challengeId: string, now: Date): Promise<OtpChallengeRecord | null> {
    return this.transitionOne("verify", challengeId, now);
  }

  markCancelled(challengeId: string, now: Date, reason?: string): Promise<OtpChallengeRecord | null> {
    return this.transitionOne("cancel", challengeId, now, reason);
  }

  private async transitionOne(action: "attempt" | "verify" | "cancel", challengeId: string, now: Date, reason?: string) {
    const [changed] = await this.transition(action, now, challengeId, reason);
    return changed ?? null;
  }

  private async transition(action: "attempt" | "verify" | "cancel" | "expire", now: Date, challengeId?: string, reason?: string) {
    const data = await unwrap(this.client.rpc("in_app_otp_transition", {
      p_table: `public."${this.table.replaceAll('"', '""')}"`,
      p_action: action,
      p_now: now.toISOString(),
      p_id: challengeId ?? null,
      p_reason: reason ?? null,
    }));
    if (!Array.isArray(data)) throw new Error("Supabase OTP transition returned an invalid result");
    return data.map(fromDb);
  }

  expireBefore(now: Date): Promise<OtpChallengeRecord[]> {
    return this.transition("expire", now);
  }
}

export const SUPABASE_IN_APP_OTP_MIGRATION_SQL = `
create table if not exists public.in_app_otp_challenges (
  id uuid primary key,
  tenant_id text not null,
  purpose text not null,
  subject_type text not null,
  subject_id text not null,
  viewer_user_id uuid not null,
  verifier_user_id uuid not null,
  code_hash text not null,
  status text not null check (status in ('active', 'verified', 'expired', 'cancelled', 'locked')),
  attempt_count integer not null default 0,
  max_attempts integer not null default 5,
  expires_at timestamptz not null,
  verified_at timestamptz,
  cancelled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  metadata jsonb not null default '{}'::jsonb
);

create unique index if not exists in_app_otp_one_active_subject
  on public.in_app_otp_challenges (tenant_id, purpose, subject_type, subject_id)
  where status = 'active';

create index if not exists in_app_otp_active_expiry
  on public.in_app_otp_challenges (expires_at)
  where status = 'active';

alter table public.in_app_otp_challenges enable row level security;
revoke all on table public.in_app_otp_challenges from public, anon, authenticated;
grant select, insert, update on table public.in_app_otp_challenges to service_role;

create or replace function public.in_app_otp_replace(p_table regclass, p_challenge jsonb)
returns jsonb
language plpgsql
set search_path = pg_catalog, public
as $replace$
declare
  saved jsonb;
  issued_at timestamptz := (p_challenge->>'created_at')::timestamptz;
begin
  perform pg_advisory_xact_lock(hashtextextended(jsonb_build_array(
    p_table::oid, p_challenge->>'tenant_id', p_challenge->>'purpose',
    p_challenge->>'subject_type', p_challenge->>'subject_id'
  )::text, 0));

  execute format($sql$
    update %s set
      status = case when expires_at <= $2 then 'expired' else 'cancelled' end,
      cancelled_at = case when expires_at > $2 then $2 else cancelled_at end,
      updated_at = $2,
      metadata = case when expires_at > $2 then metadata || '{"cancelReason":"replaced_by_new_active_challenge"}'::jsonb else metadata end
    where status = 'active'
      and tenant_id = $1->>'tenant_id' and purpose = $1->>'purpose'
      and subject_type = $1->>'subject_type' and subject_id = $1->>'subject_id'
  $sql$, p_table) using p_challenge, issued_at;

  execute format($sql$
    insert into %1$s as c (id, tenant_id, purpose, subject_type, subject_id,
      viewer_user_id, verifier_user_id, code_hash, status, attempt_count, max_attempts,
      expires_at, verified_at, cancelled_at, created_at, updated_at, metadata)
    select id, tenant_id, purpose, subject_type, subject_id,
      viewer_user_id, verifier_user_id, code_hash, status, attempt_count, max_attempts,
      expires_at, verified_at, cancelled_at, created_at, updated_at, metadata
    from jsonb_populate_record(null::%1$s, $1)
    returning to_jsonb(c)
  $sql$, p_table) into saved using p_challenge;
  return saved;
end
$replace$;

create or replace function public.in_app_otp_transition(
  p_table regclass, p_action text, p_now timestamptz, p_id uuid, p_reason text
)
returns jsonb
language plpgsql
set search_path = pg_catalog, public
as $transition$
declare
  changed_rows jsonb;
begin
  if p_action not in ('attempt', 'verify', 'cancel', 'expire') or (p_action <> 'expire' and p_id is null) then
    raise exception 'Invalid OTP challenge transition';
  end if;

  execute format($sql$
    with changed as (
      update %s as c set
        attempt_count = case when $1 = 'attempt' then attempt_count + 1 else attempt_count end,
        status = case
          when $1 = 'attempt' and attempt_count + 1 >= max_attempts then 'locked'
          when $1 = 'verify' then 'verified'
          when $1 = 'cancel' then 'cancelled'
          when $1 = 'expire' then 'expired'
          else status
        end,
        verified_at = case when $1 = 'verify' then $2 else verified_at end,
        cancelled_at = case when $1 = 'cancel' then $2 else cancelled_at end,
        metadata = case when $1 = 'cancel' and $4 is not null then metadata || jsonb_build_object('cancelReason', $4) else metadata end,
        updated_at = $2
      where status = 'active'
        and (($1 = 'expire' and expires_at <= $2) or ($1 <> 'expire' and id = $3 and expires_at > $2))
      returning to_jsonb(c) as row_data
    )
    select coalesce(jsonb_agg(row_data), '[]'::jsonb) from changed
  $sql$, p_table) into changed_rows using p_action, p_now, p_id, p_reason;
  return changed_rows;
end
$transition$;

revoke all on function public.in_app_otp_replace(regclass, jsonb) from public, anon, authenticated;
revoke all on function public.in_app_otp_transition(regclass, text, timestamptz, uuid, text) from public, anon, authenticated;
grant execute on function public.in_app_otp_replace(regclass, jsonb) to service_role;
grant execute on function public.in_app_otp_transition(regclass, text, timestamptz, uuid, text) to service_role;
`;
