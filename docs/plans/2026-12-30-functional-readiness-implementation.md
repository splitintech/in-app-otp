# in-app-otp implementation and acceptance plan

30 December 2026 · Implementation and acceptance record · [Functional readiness audit](https://github.com/splitintech/in-app-otp/blob/2b752053bc3b0582a90998ec7f697abc1fcb1f80/docs/audits/2026-12-30-functional-readiness.md) · [Planning baseline](https://github.com/splitintech/in-app-otp/commit/2b752053bc3b0582a90998ec7f697abc1fcb1f80).

**Starting point.** Local two-person handoff, adapters and build verified. The implementation also reviewed the open standalone repository PRs. They covered dependency updates and contained no handoff changes.

**Accountable roles.** The package maintainer owns the handoff contract. The embedding service owns authentication, durable storage and the two-device trial.

**Prepare before starting.** Prepare two authenticated test actors with separate devices, a disposable durable store, a short test expiry and a packed candidate built from the release revision.

## Remaining audit items

| Audited workflow | Open work recorded in the audit | Steps |
| --- | --- | --- |
| Create and redeem | Run the two roles in separate authenticated sessions and verify expiry, duplicate submission and retries against the host store. | 1, 2, 3, 4 |
| Transport and delivery | SMS/email delivery, production storage and the host's identity system are separate integration responsibilities. | 1, 3, 4 |

The [public npm version query](https://registry.npmjs.org/@splitin%2Fin-app-otp/0.2.0) returned HTTP 404 during implementation. The supported route for this candidate is a tarball built from the reviewed Git revision.

## Implementation sequence

### 1. Write down the handoff contract

Trace create, display, submit, expire and redeem through the core, adapters and React surfaces. Define the participant bindings, expiry clock, attempts limit and terminal state using the existing API.

**Acceptance.** The host and package agree on which user may see or redeem the code, and tests cover the boundary between the two roles.

### 2. Qualify durability and a single redemption

Use the host’s actual repository adapter in a disposable database. Exercise wrong attempts, stale challenges, replacement, simultaneous valid submissions and process restart between challenge creation and redemption.

**Acceptance.** The store retains the expiry and attempt count across restart, and concurrent submissions produce exactly one completed handoff.

### 3. Run a two-device acceptance test

Show the code in one authenticated app session and enter it on the second device. Repeat after expiry, after session loss and with the roles exchanged where supported. Check accessibility and the final user-visible state.

**Acceptance.** Both devices display the same server decision after refresh. A third person or obsolete code cannot complete the challenge.

### 4. Ship the tested library and host pairing

Build the distributable, verify subpath/types in a clean host and decide the supported source or npm install channel. Document host storage expectations, expiry behavior and recovery. Observe one newly created test handoff after the release.

**Acceptance.** A clean consumer reproduces the two-device path with the released artifact. The README and package metadata identify the version actually obtainable.

## Acceptance record

| Step | Result | Evidence |
| --- | --- | --- |
| 1. Participant and host contract | Qualified in the package and fixture | The host obtains actor and tenant from the session and binds them to the subject and its two distinct participants. The creator gets plaintext only if they are the viewer. The verifier and event consumers receive no plaintext. The server checks the verifier binding and attempt budget. |
| 2. Durable single redemption | Qualified against disposable PostgreSQL and PostgREST | The packed Supabase adapter used `@supabase/postgrest-js` 2.121.0 to call PostgREST 18.0 over HTTP backed by PostgreSQL 17.11. The fixture generated a short-lived service role token with `jose` 6.3.1. Anonymous requests could read neither challenge rows nor execute mutation functions. Two app processes raced one valid redemption and recorded one verified event. Wrong attempts locked atomically. Restart and migration reapplication preserved the previously issued challenge, expiry and attempt count. Concurrent replacement left one active challenge and kept the prior challenge terminal. |
| 3. Two-device acceptance | Virtual browser acceptance passed | Independent Chromium 161.0.8219.4 Pixel 7 and WebKit 27.2 iPhone 13 contexts used separate database-backed sessions. The UI exposed the code by accessible name and accepted keyboard entry. Both roles saw verified status after refresh. The roles exchanged successfully. The verifier saw expiry and session revocation. An unrelated user and a different tenant received a denial. Physical iOS Safari and Android Chrome trials remain with the host. |
| 4. Package and host pairing | Source tarball qualified in a clean fixture consumer | The `@splitin/in-app-otp@0.2.0` package passed the clean install, six ESM and CJS entry points, TypeScript declarations and authenticated fixture handoff. The public [SplitIn OTP playground](https://www.splitin.net/dev-tools/otp) returned HTTP 200 with its OTP playground title. Candidate adoption by a host, hosted database migration, a hosted authenticated handoff and production promotion require the embedding service. |

## Verification

- `npm test` covers the core, REST/Express/Supabase contracts and React. The suite includes competing valid comparisons and a comparison that finishes exactly at the deadline.
- `npm run build` and `npm run check:packed` exercise the normal release toolchain and clean package imports.
- `npm run check:host` provisions a local PostgreSQL instance, starts PostgREST 18.0 on loopback, installs its own tarball, type-checks the official client pairing and bundles the public React subpath. CI invokes it on Node 24 and verifies the checksum of the official PostgREST Linux x86-64 release asset. Install PostgreSQL 15 or newer, PostgREST 18.0, and Playwright Chromium and WebKit first. The local runtime was Node 24.13.1. Node 22.22.0 was also used for the package build and tests.
- `npm run check:migration` checks retained repository migration provenance. The host test separately executes the OTP database migration twice with an existing challenge.
- SMS and email delivery are outside the in-app handoff. The fixture used synthetic participants and the disposable host owns its sessions and relational storage.

## Recovery and host handoff

1. The maintainer builds the reviewed Git revision and gives the host the tarball, revision and digest. The host verifies its Supabase service-role connection and applies the packaged migration before deploying the adapter. Keep participant IDs, challenge IDs, expiry and attempts during upgrades.
2. The host chooses an authorized code delivery flow. The fixture lets the viewer create and display a one-time result. A workflow initiated by the verifier or offering a redisplayed code uses a short-lived viewer delivery store. Preserve the durable challenge row when presentation resets.
3. The host runs a physical iOS Safari and Android Chrome trial using two authenticated test accounts. Include retry, expiry, replacement and session loss, then record a fresh handoff after deploying the pairing.
4. If the migration or adapter is incompatible, pause issuance and preserve challenge rows. Validate rollback against existing rows and in-flight requests before enabling creation or redemption. Reconcile downstream business actions by challenge ID so a repeated request cannot apply an already completed action twice.

## Source and test references

- [tests/core.test.ts](https://github.com/splitintech/in-app-otp/blob/2b752053bc3b0582a90998ec7f697abc1fcb1f80/tests/core.test.ts)
- [tests/adapters.test.ts](https://github.com/splitintech/in-app-otp/blob/2b752053bc3b0582a90998ec7f697abc1fcb1f80/tests/adapters.test.ts)
- [tests/react.test.tsx](https://github.com/splitintech/in-app-otp/blob/2b752053bc3b0582a90998ec7f697abc1fcb1f80/tests/react.test.tsx)
- [README.md](https://github.com/splitintech/in-app-otp/blob/2b752053bc3b0582a90998ec7f697abc1fcb1f80/README.md)
