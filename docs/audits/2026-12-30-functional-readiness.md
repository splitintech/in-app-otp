# in-app-otp functional readiness audit

30 December 2026 · Reviewed `main` at [a05a2418ea](https://github.com/splitintech/in-app-otp/commit/a05a2418ea02cc7bb26b005883abdd1d6d002d33).

**Local two-person handoff, adapters and build verified.**

A framework-neutral package and React components support challenge creation, code entry and verification. The integrating service owns authentication, persistence, expiry and abuse controls appropriate to its deployment.

## User workflows and backend coverage

| Workflow | Evidence at this revision | Remaining boundary |
| --- | --- | --- |
| Create and redeem | Core and adapter tests exercise the challenge lifecycle. The React suite covers the viewer and verifier surfaces. | Run the two roles in separate authenticated sessions and verify expiry, duplicate submission and retries against the host store. |
| Transport and delivery | The intended experience shows the code inside applications already open to the participants. | SMS/email delivery, production storage and the host's identity system are separate integration responsibilities. |

## Verification record

| Check | Entry point | Observed result |
| --- | --- | --- |
| build | `npm run build` | Passed |
| tests | `npm test` | Passed · 17 passed (17) |

GitHub reported **success** on the reviewed commit.

- [check (22)](https://github.com/splitintech/in-app-otp/actions/runs/51585204471/job/159436801367) — success.
- [check (24)](https://github.com/splitintech/in-app-otp/actions/runs/51585204471/job/159436800797) — success.

## Distribution and hosted evidence

GitHub listed no published release for this repository at the time of review. The source revision is identified above.

| Exact package checked | Registry response |
| --- | --- |
| [@splitin/in-app-otp@0.2.0](https://registry.npmjs.org/@splitin%2Fin-app-otp/0.2.0) | HTTP 404 · version unavailable from the public registry |

The [public engineering page](https://www.splitin.net/engineering/open-internal-tools/in-app-otp) returned HTTP 200 with Vercel’s `react-request-ssr` response header and a heading in the original HTML. This checks the product page. The workflow results above describe the executable itself.

## Acceptance still open

Qualify one host handoff on two devices and persist the server decision across a restart and simultaneous submissions.

## Reviewed source

- [tests/core.test.ts](https://github.com/splitintech/in-app-otp/blob/a05a2418ea02cc7bb26b005883abdd1d6d002d33/tests/core.test.ts)
- [tests/adapters.test.ts](https://github.com/splitintech/in-app-otp/blob/a05a2418ea02cc7bb26b005883abdd1d6d002d33/tests/adapters.test.ts)
- [tests/react.test.tsx](https://github.com/splitintech/in-app-otp/blob/a05a2418ea02cc7bb26b005883abdd1d6d002d33/tests/react.test.tsx)
- [README.md](https://github.com/splitintech/in-app-otp/blob/a05a2418ea02cc7bb26b005883abdd1d6d002d33/README.md)
