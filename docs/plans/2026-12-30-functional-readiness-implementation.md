# in-app-otp implementation and acceptance plan

30 December 2026 · Proposed work · [Functional readiness audit](https://github.com/splitintech/in-app-otp/blob/2b752053bc3b0582a90998ec7f697abc1fcb1f80/docs/audits/2026-12-30-functional-readiness.md) · [Planning baseline](https://github.com/splitintech/in-app-otp/commit/2b752053bc3b0582a90998ec7f697abc1fcb1f80).

**Starting point.** Local two-person handoff, adapters and build verified.

**Accountable roles.** The package maintainer owns the handoff contract. The embedding service owns authentication, durable storage and the two-device trial.

**Prepare before starting.** Prepare two authenticated test actors with separate devices, a disposable durable store, a short test expiry and a packed candidate built from the release revision.

## Remaining audit items

| Audited workflow | Open work recorded in the audit | Steps |
| --- | --- | --- |
| Create and redeem | Run the two roles in separate authenticated sessions and verify expiry, duplicate submission and retries against the host store. | 1, 2, 3, 4 |
| Transport and delivery | SMS/email delivery, production storage and the host's identity system are separate integration responsibilities. | 1, 3, 4 |

The public version queries returned [@splitin/in-app-otp@0.2.0](https://registry.npmjs.org/@splitin%2Fin-app-otp/0.2.0) (HTTP 404). The release steps below use those results as the starting point.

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

## Verification

- Run core, adapter and React tests. `npm test`.
- Build package outputs. `npm run build`.
- Validate the distributable before a host test. `npm run check:packed`.

## Recovery and handoff

Keep existing challenges bound to their original participants and expiry across upgrades. If a store migration is incompatible, pause challenge creation, preserve existing records, and validate the previous adapter before resuming.

## Source and test references

- [tests/core.test.ts](https://github.com/splitintech/in-app-otp/blob/2b752053bc3b0582a90998ec7f697abc1fcb1f80/tests/core.test.ts)
- [tests/adapters.test.ts](https://github.com/splitintech/in-app-otp/blob/2b752053bc3b0582a90998ec7f697abc1fcb1f80/tests/adapters.test.ts)
- [tests/react.test.tsx](https://github.com/splitintech/in-app-otp/blob/2b752053bc3b0582a90998ec7f697abc1fcb1f80/tests/react.test.tsx)
- [README.md](https://github.com/splitintech/in-app-otp/blob/2b752053bc3b0582a90998ec7f697abc1fcb1f80/README.md)
