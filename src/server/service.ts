import {
  DEFAULT_OTP_DIGITS,
  DEFAULT_OTP_MAX_ATTEMPTS,
  DEFAULT_OTP_TTL_SECONDS,
  type CancelOtpChallengeInput,
  type CreateOtpChallengeInput,
  type CreateOtpChallengeResult,
  type ExpireOtpChallengesInput,
  type GetOtpChallengeInput,
  type OtpChallengeRecord,
  type OtpChallengeStore,
  type OtpPublicChallenge,
  type OtpServiceDeps,
  type OtpServiceResult,
  type VerifyOtpChallengeInput,
} from "../core/types";
import { isVerifier, isViewer, normalizeOtpCode, toPublicChallenge } from "../core/sanitize";

function fail<T>(code: OtpServiceResult<T>["code"], message: string): OtpServiceResult<T> {
  return { ok: false, code, message };
}

function addSeconds(date: Date, seconds: number): Date {
  return new Date(date.getTime() + seconds * 1000);
}

function inactiveResult(challenge: OtpChallengeRecord | null, now: Date): OtpServiceResult | null {
  if (!challenge || challenge.status === "cancelled") return fail("OTP_NOT_FOUND", "OTP challenge is not active");
  if (challenge.status === "verified") return fail("OTP_ALREADY_VERIFIED", "OTP challenge is already verified");
  if (challenge.status === "locked") return fail("OTP_LOCKED", "OTP challenge is locked");
  if (challenge.status === "expired" || challenge.expiresAt <= now) return fail("OTP_EXPIRED", "OTP challenge has expired");
  return null;
}

async function rejectedTransition(deps: OtpServiceDeps, challengeId: string, now: Date): Promise<OtpServiceResult> {
  const current = await expireIfDue(deps.store, await deps.store.findById(challengeId), now);
  return inactiveResult(current, now) ?? fail("OTP_NOT_FOUND", "OTP challenge was not updated");
}

async function expireIfDue(store: OtpChallengeStore, challenge: OtpChallengeRecord | null, now: Date) {
  if (challenge?.status === "active" && challenge.expiresAt <= now) {
    await store.expireBefore(now);
    return store.findById(challenge.id);
  }
  return challenge;
}

async function ensureAuthorized(
  deps: OtpServiceDeps,
  action: "create" | "view" | "verify" | "cancel",
  challenge: OtpPublicChallenge,
  actor: CreateOtpChallengeInput["actor"],
): Promise<boolean> {
  if (actor?.tenantId !== undefined && actor.tenantId !== challenge.tenantId) return false;
  return Boolean(await deps.authorize({ action, challenge, actor }));
}

async function emit(deps: OtpServiceDeps, type: Parameters<NonNullable<OtpServiceDeps["onEvent"]>>[0]["type"], challenge: OtpPublicChallenge, input: { actor?: CreateOtpChallengeInput["actor"]; code?: OtpServiceResult["code"]; metadata?: Record<string, unknown> }) {
  await deps.onEvent?.({ type, challenge, actor: input.actor, code: input.code, metadata: input.metadata });
}

export async function createOtpChallenge(
  input: CreateOtpChallengeInput,
  deps: OtpServiceDeps,
): Promise<CreateOtpChallengeResult> {
  const now = deps.clock.now();
  const ttlSeconds = input.ttlSeconds ?? DEFAULT_OTP_TTL_SECONDS;
  const maxAttempts = input.maxAttempts ?? DEFAULT_OTP_MAX_ATTEMPTS;
  const expiresAt = addSeconds(now, ttlSeconds);
  const bindings = [input.tenantId, input.purpose, input.subjectType, input.subjectId, input.viewerUserId, input.verifierUserId];
  if (bindings.some((binding) => typeof binding !== "string" || !binding.trim()) || input.viewerUserId === input.verifierUserId) {
    return fail("OTP_INVALID", "OTP requires a subject and two distinct participants");
  }
  if (!Number.isSafeInteger(ttlSeconds) || ttlSeconds < 1 || !Number.isFinite(expiresAt.getTime()) ||
      !Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 2_147_483_647) {
    return fail("OTP_INVALID", "OTP expiry and attempt limit must be positive whole numbers");
  }
  const id = deps.generateId();
  const code = deps.generateCode(DEFAULT_OTP_DIGITS);

  if (!/^\d{4}$/.test(code)) {
    throw new Error("OTP generator must return exactly 4 numeric digits");
  }

  const draft: OtpPublicChallenge = {
    id,
    tenantId: input.tenantId,
    purpose: input.purpose,
    subjectType: input.subjectType,
    subjectId: input.subjectId,
    viewerUserId: input.viewerUserId,
    verifierUserId: input.verifierUserId,
    status: "active",
    attemptCount: 0,
    maxAttempts,
    expiresAt,
    verifiedAt: null,
    cancelledAt: null,
    createdAt: now,
    updatedAt: now,
    metadata: input.metadata ?? {},
    codeAvailable: false,
  };

  if (!(await ensureAuthorized(deps, "create", draft, input.actor))) {
    return fail("OTP_UNAUTHORIZED", "Not authorized to create this OTP challenge");
  }

  const codeHash = await deps.hashCode(code, draft);
  const record: OtpChallengeRecord & { plainCode?: string } = {
    ...draft,
    codeHash,
    plainCode: code,
  };
  const saved = await deps.store.upsertActiveChallenge(record);
  const publicChallenge = toPublicChallenge(saved);
  await emit(deps, "created", publicChallenge, { actor: input.actor, code: "OTP_CREATED" });

  return {
    ok: true,
    code: "OTP_CREATED",
    challenge: publicChallenge,
    ...(isViewer(saved, input.actor?.id) ? { viewerCode: code } : {}),
  };
}

export async function getOtpChallengeForViewer(
  input: GetOtpChallengeInput,
  deps: OtpServiceDeps,
): Promise<OtpServiceResult<OtpPublicChallenge>> {
  const existing = await deps.store.findById(input.challengeId);
  if (!existing) return fail("OTP_NOT_FOUND", "OTP challenge was not found");

  if (!(await ensureAuthorized(deps, "view", toPublicChallenge(existing), input.actor))) {
    return fail("OTP_UNAUTHORIZED", "Not authorized to view this OTP challenge");
  }

  const challenge = await expireIfDue(deps.store, existing, deps.clock.now());
  if (!challenge) return fail("OTP_NOT_FOUND", "OTP challenge was not found");
  const publicChallenge = toPublicChallenge(challenge);
  const plainCode = challenge.status === "active" && isViewer(challenge, input.actor?.id)
    ? await deps.store.getPlainCodeForViewer?.(challenge.id)
    : null;
  const responseChallenge = toPublicChallenge(challenge, plainCode ?? undefined);
  await emit(deps, "viewed", publicChallenge, { actor: input.actor });
  return { ok: true, code: "OTP_CREATED", challenge: responseChallenge };
}

export async function verifyOtpChallenge(
  input: VerifyOtpChallengeInput,
  deps: OtpServiceDeps,
): Promise<OtpServiceResult<OtpPublicChallenge>> {
  const challenge = await deps.store.findById(input.challengeId);
  if (!challenge) return fail("OTP_NOT_FOUND", "OTP challenge was not found");

  const publicChallenge = toPublicChallenge(challenge);
  if (!isVerifier(challenge, input.actor?.id) || !(await ensureAuthorized(deps, "verify", publicChallenge, input.actor))) {
    return fail("OTP_UNAUTHORIZED", "Not authorized to verify this OTP challenge");
  }

  const now = deps.clock.now();
  const current = await expireIfDue(deps.store, challenge, now);
  const inactive = inactiveResult(current, now);
  if (inactive) return inactive;

  const normalized = typeof input.code === "string" ? normalizeOtpCode(input.code, DEFAULT_OTP_DIGITS) : "";
  const matches = normalized.length === DEFAULT_OTP_DIGITS && await deps.compareCode(normalized, challenge.codeHash, publicChallenge);
  const transitionTime = deps.clock.now();

  if (!matches) {
    const updated = await deps.store.incrementAttemptsAndMaybeLock(challenge.id, challenge.maxAttempts, transitionTime);
    if (!updated) return rejectedTransition(deps, challenge.id, transitionTime);
    const failedChallenge = toPublicChallenge(updated);
    await emit(deps, failedChallenge.status === "locked" ? "locked" : "failed", failedChallenge, {
      actor: input.actor,
      code: failedChallenge.status === "locked" ? "OTP_LOCKED" : "OTP_INVALID",
    });
    return fail(failedChallenge.status === "locked" ? "OTP_LOCKED" : "OTP_INVALID", "Invalid OTP code");
  }

  const verified = await deps.store.markVerified(challenge.id, transitionTime);
  if (!verified) return rejectedTransition(deps, challenge.id, transitionTime);
  const verifiedChallenge = toPublicChallenge(verified);
  await emit(deps, "verified", verifiedChallenge, { actor: input.actor, code: "OTP_VERIFIED" });
  return { ok: true, code: "OTP_VERIFIED", challenge: verifiedChallenge };
}

export async function cancelOtpChallenge(
  input: CancelOtpChallengeInput,
  deps: OtpServiceDeps,
): Promise<OtpServiceResult<OtpPublicChallenge>> {
  const challenge = await deps.store.findById(input.challengeId);
  if (!challenge) return fail("OTP_NOT_FOUND", "OTP challenge was not found");

  const publicChallenge = toPublicChallenge(challenge);
  if (!(await ensureAuthorized(deps, "cancel", publicChallenge, input.actor))) {
    return fail("OTP_UNAUTHORIZED", "Not authorized to cancel this OTP challenge");
  }

  const now = deps.clock.now();
  const cancelled = await deps.store.markCancelled(challenge.id, now, input.reason);
  if (!cancelled) return rejectedTransition(deps, challenge.id, now);
  const cancelledChallenge = toPublicChallenge(cancelled);
  await emit(deps, "cancelled", cancelledChallenge, { actor: input.actor, metadata: { reason: input.reason } });
  return { ok: true, code: "OTP_CANCELLED", challenge: cancelledChallenge };
}

export async function expireOtpChallenges(
  input: ExpireOtpChallengesInput,
  deps: Pick<OtpServiceDeps, "store" | "clock" | "onEvent">,
): Promise<OtpPublicChallenge[]> {
  const expired = await deps.store.expireBefore(input.now ?? deps.clock.now());
  const publicChallenges = expired.map((challenge) => toPublicChallenge(challenge));
  for (const challenge of publicChallenges) {
    await deps.onEvent?.({ type: "expired", challenge, code: "OTP_EXPIRED" });
  }
  return publicChallenges;
}

export function createDefaultOtpAuthorization() {
  return ({ actor, action, challenge }: Parameters<OtpServiceDeps["authorize"]>[0]) => {
    if (!actor?.id) return false;
    if (actor.tenantId !== undefined && actor.tenantId !== challenge.tenantId) return false;
    if (action === "view") return actor.id === challenge.viewerUserId || actor.id === challenge.verifierUserId;
    if (action === "verify") return actor.id === challenge.verifierUserId;
    if (action === "cancel") return actor.id === challenge.viewerUserId || actor.id === challenge.verifierUserId;
    return actor.id === challenge.viewerUserId || actor.id === challenge.verifierUserId;
  };
}

export type { OtpChallengeStore };
