import assert from "node:assert/strict";
import { execFileSync, fork, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { SignJWT } from "jose";
import { PostgrestClient } from "@supabase/postgrest-js";
import { chromium, devices, webkit } from "playwright";

const root = process.cwd();
const temp = await mkdtemp(join(tmpdir(), "otp-host-"));
const consumer = join(temp, "consumer");
const pgBin = process.env.OTP_TEST_PG_BIN ?? execFileSync("pg_config", ["--bindir"], { encoding: "utf8" }).trim();
const postgrestBinary = process.env.OTP_TEST_POSTGREST ?? "postgrest";
const dbOptions = { host: temp, database: "postgres", user: "otp_fixture_admin", port: 5432 };
const workers = new Set();
let postgresqlStarted = false;
let postgrest;
let postgrestUrl;
let serviceToken;
let db;
let mobile;
let safari;

const viewerId = randomUUID();
const verifierId = randomUUID();
const outsiderId = randomUUID();
const viewerSession = randomUUID();
const verifierSession = randomUUID();
const outsiderSession = randomUUID();
const otherTenantSession = randomUUID();

function run(command, args, cwd = root) {
  return execFileSync(command, args, { cwd, encoding: "utf8" });
}

async function startPostgrest() {
  const reserving = createServer().listen(0, "127.0.0.1");
  await once(reserving, "listening");
  const { port } = reserving.address();
  await new Promise((resolve) => reserving.close(resolve));
  postgrestUrl = "http://127.0.0.1:" + port;

  const database = new URL("postgresql://otp_fixture_authenticator@localhost/postgres");
  database.searchParams.set("host", temp);
  const jwtSecret = randomBytes(32).toString("hex");
  serviceToken = await new SignJWT({ role: "service_role" })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("15m")
    .sign(new TextEncoder().encode(jwtSecret));

  postgrest = spawn(postgrestBinary, [], {
    env: {
      PATH: process.env.PATH,
      DYLD_LIBRARY_PATH: process.env.DYLD_LIBRARY_PATH,
      PGRST_DB_URI: database.toString(),
      PGRST_DB_SCHEMAS: "public",
      PGRST_DB_ANON_ROLE: "anon",
      PGRST_JWT_SECRET: jwtSecret,
      PGRST_SERVER_HOST: "127.0.0.1",
      PGRST_SERVER_PORT: String(port),
    },
    stdio: ["ignore", "inherit", "inherit"],
  });
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (postgrest.exitCode !== null || postgrest.signalCode !== null) break;
    const response = await fetch(postgrestUrl, { signal: AbortSignal.timeout(250) }).catch(() => null);
    if (response?.ok) {
      await response.body?.cancel();
      return;
    }
    await delay(100);
  }
  throw new Error("PostgREST did not become ready on loopback");
}

async function stopPostgrest() {
  if (!postgrest || postgrest.exitCode !== null || postgrest.signalCode !== null) return;
  const stopped = once(postgrest, "exit");
  postgrest.kill();
  await stopped;
}

async function startHost() {
  const worker = fork(join(consumer, "server.mjs"), [], {
    env: {
      ...process.env,
      OTP_FIXTURE_DATABASE: JSON.stringify(dbOptions),
      OTP_FIXTURE_POSTGREST_URL: postgrestUrl,
      OTP_FIXTURE_POSTGREST_TOKEN: serviceToken,
    },
  });
  workers.add(worker);
  worker.once("exit", () => workers.delete(worker));
  const [origin] = await Promise.race([
    once(worker, "message").then(([port]) => ["http://127.0.0.1:" + port]),
    once(worker, "exit").then(([code]) => { throw new Error("OTP fixture exited during startup: " + code); }),
  ]);
  return { origin, worker };
}

async function stopHost(worker) {
  const stopped = once(worker, "exit");
  worker.disconnect();
  await stopped;
}

async function request(origin, session, route, payload) {
  const headers = new Headers();
  if (session) headers.set("cookie", "otp_fixture=" + session);
  if (payload) headers.set("content-type", "application/json");
  const response = await fetch(origin + "/otp/challenges" + route, {
    method: payload ? "POST" : "GET", headers, body: payload && JSON.stringify(payload),
  });
  assert.equal(response.headers.get("cache-control"), "no-store");
  const result = await response.json();
  assert.equal(result.challenge?.codeHash, undefined);
  assert.equal(result.challenge?.plainCode, undefined);
  return { status: response.status, result };
}

async function create(origin, subjectId, session = viewerSession) {
  const { status, result } = await request(origin, session, "", { subjectId });
  assert.equal(status, 201, JSON.stringify(result));
  assert.ok(result.challenge.id);
  return result;
}

const get = (origin, session, id) => request(origin, session, "/" + id);
const verify = (origin, session, id, code) => request(origin, session, "/" + id + "/verify", { code });
const wrongCode = (correct) => correct === "0000" ? "0001" : "0000";

async function subject(name, { swapped = false, ttl = 90, attempts = 4 } = {}) {
  await db.query("insert into handoffs values ($1, 'fixture', $2, $3, $4, $5)", [
    name, swapped ? verifierId : viewerId, swapped ? viewerId : verifierId, ttl, attempts,
  ]);
}

function browserUrl(origin, role, subjectId, challengeId) {
  const url = new URL(origin);
  url.searchParams.set("role", role);
  url.searchParams.set("subject", subjectId);
  if (challengeId) url.searchParams.set("challenge", challengeId);
  return url.toString();
}

async function signIn(context, origin, token) {
  await context.addCookies([{ name: "otp_fixture", value: token, url: origin, httpOnly: true, sameSite: "Strict" }]);
}

try {
  const postgrestVersion = run(postgrestBinary, ["--version"]).trim();
  assert.match(postgrestVersion, /^PostgREST 18\.0(?:\s|$)/i);
  const postgresVersion = run(join(pgBin, "postgres"), ["--version"]).trim();
  const postgresMajor = Number(postgresVersion.match(/PostgreSQL\) (\d+)/)?.[1]);
  assert.ok(postgresMajor >= 15, "PostgREST 18.0 requires PostgreSQL 15 or newer. Set OTP_TEST_PG_BIN to its bin directory.");
  await mkdir(consumer);
  await writeFile(join(consumer, "package.json"), '{"private":true,"type":"module"}\n');
  const [pack] = JSON.parse(run("npm", ["pack", "--json", "--pack-destination", temp]));
  run("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund",
    ...(process.env.PACK_OFFLINE ? ["--offline"] : []), join(temp, pack.filename)], consumer);
  await cp(join(root, "tests", "packed-host"), consumer, { recursive: true });
  const consumerModules = join(consumer, "node_modules");
  await symlink(join(root, "node_modules", "pg"), join(consumerModules, "pg"), "dir");
  await symlink(join(root, "node_modules", "@supabase"), join(consumerModules, "@supabase"), "dir");
  await symlink(join(root, "node_modules", "@types"), join(consumerModules, "@types"), "dir");
  run(join(root, "node_modules", ".bin", "tsc"), [
    "--noEmit", "--strict", "--module", "NodeNext", "--target", "es2022", "--jsx", "react-jsx",
    "browser.tsx", "postgrest-client.mts",
  ], consumer);
  run(join(root, "node_modules", ".bin", "esbuild"), [
    "browser.tsx", "--bundle", "--jsx=automatic", "--platform=browser", "--outfile=browser.js",
  ], consumer);

  const data = join(temp, "data");
  const log = join(temp, "postgres.log");
  run(join(pgBin, "initdb"), ["-D", data, "-U", dbOptions.user, "-A", "trust", "--no-locale", "-E", "UTF8"]);
  run(join(pgBin, "pg_ctl"), ["-D", data, "-l", log, "-o", "-h '' -k " + temp, "-w", "start"]);
  postgresqlStarted = true;
  db = new pg.Pool(dbOptions);
  const migrationEntry = join(consumer, "migration.mjs");
  await writeFile(migrationEntry, 'export { SUPABASE_IN_APP_OTP_MIGRATION_SQL } from "@splitin/in-app-otp/adapters/supabase";\n');
  const { SUPABASE_IN_APP_OTP_MIGRATION_SQL: migration } = await import(pathToFileURL(migrationEntry));
  await db.query(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create role otp_fixture_authenticator login noinherit;
    grant anon, authenticated, service_role to otp_fixture_authenticator;
    revoke create on schema public from public;
    create table sessions (token uuid primary key, actor_id uuid not null, tenant_id text not null);
    create table handoffs (
      subject_id text primary key, tenant_id text not null, viewer_id uuid not null, verifier_id uuid not null,
      ttl_seconds integer not null, max_attempts integer not null
    );
    create table handoff_events (challenge_id uuid not null, event text not null);
  `);
  await db.query(migration);
  await db.query("insert into sessions values ($1, $2, 'fixture'), ($3, $4, 'fixture'), ($5, $6, 'fixture'), ($7, $2, 'another-tenant')", [
    viewerSession, viewerId, verifierSession, verifierId, outsiderSession, outsiderId, otherTenantSession,
  ]);
  const { rows: [dbVersion] } = await db.query("show server_version");
  const { rows: [grants] } = await db.query(`
    select has_table_privilege('authenticated', 'public.in_app_otp_challenges', 'SELECT') as table_reader,
           has_function_privilege('anon', 'public.in_app_otp_replace(regclass,jsonb)', 'EXECUTE') as rpc_caller
  `);
  assert.deepEqual(grants, { table_reader: false, rpc_caller: false });

  await startPostgrest();
  const anonymous = new PostgrestClient(postgrestUrl);
  const anonymousRows = await anonymous.from("in_app_otp_challenges").select();
  assert.equal(anonymousRows.data, null);
  assert.ok(anonymousRows.status === 401 || anonymousRows.status === 403);
  const anonymousRpc = await anonymous.rpc("in_app_otp_transition", {
    p_table: "public.in_app_otp_challenges",
    p_action: "expire",
    p_now: new Date().toISOString(),
    p_id: null,
    p_reason: null,
  });
  assert.equal(anonymousRpc.data, null);
  assert.ok(anonymousRpc.status === 401 || anonymousRpc.status === 403);

  let app = await startHost();
  await subject("restart");
  const restart = await create(app.origin, "restart");
  assert.match(restart.viewerCode, /^\d{4}$/);
  const restartId = restart.challenge.id;
  assert.equal((await verify(app.origin, verifierSession, restartId, wrongCode(restart.viewerCode))).result.code, "OTP_INVALID");
  await stopHost(app.worker);
  await db.query(migration);
  app = await startHost();
  const restored = await get(app.origin, verifierSession, restartId);
  assert.equal(restored.result.challenge.attemptCount, 1);
  assert.equal(restored.result.challenge.expiresAt, restart.challenge.expiresAt);
  assert.equal(restored.result.challenge.code, undefined);
  assert.equal((await get(app.origin, viewerSession, restartId)).result.challenge.code, undefined);
  assert.equal((await verify(app.origin, verifierSession, restartId, restart.viewerCode)).result.code, "OTP_VERIFIED");

  await subject("parallel");
  const parallel = await create(app.origin, "parallel");
  const id = parallel.challenge.id;
  const peer = await startHost();
  const claims = await Promise.all([
    verify(app.origin, verifierSession, id, parallel.viewerCode),
    verify(peer.origin, verifierSession, id, parallel.viewerCode),
  ]);
  assert.deepEqual(claims.map(({ result }) => result.code).sort(), ["OTP_ALREADY_VERIFIED", "OTP_VERIFIED"]);
  const { rows: events } = await db.query("select event from handoff_events where challenge_id = $1 and event = 'verified'", [id]);
  assert.deepEqual(events, [{ event: "verified" }]);
  const cancel = await request(app.origin, viewerSession, "/" + id + "/cancel", { reason: "fixture" });
  assert.equal(cancel.result.code, "OTP_ALREADY_VERIFIED");

  await subject("attempts", { attempts: 2 });
  const limited = await create(app.origin, "attempts");
  const submitWrong = (origin) => verify(origin, verifierSession, limited.challenge.id, wrongCode(limited.viewerCode));
  const wrongResults = await Promise.all([submitWrong(app.origin), submitWrong(peer.origin)]);
  assert.deepEqual(wrongResults.map(({ result }) => result.code).sort(), ["OTP_INVALID", "OTP_LOCKED"]);
  assert.equal((await verify(app.origin, verifierSession, limited.challenge.id, limited.viewerCode)).result.code, "OTP_LOCKED");
  const limitedView = (await get(app.origin, viewerSession, limited.challenge.id)).result.challenge;
  assert.equal(limitedView.status, "locked");
  assert.equal(limitedView.attemptCount, 2);

  await subject("replacement");
  const previous = await create(app.origin, "replacement");
  const replacements = await Promise.all([create(app.origin, "replacement"), create(peer.origin, "replacement")]);
  assert.equal((await verify(app.origin, verifierSession, previous.challenge.id, previous.viewerCode)).result.code, "OTP_NOT_FOUND");
  const replacementsStatus = await Promise.all(replacements.map(async ({ challenge }) =>
    (await get(app.origin, verifierSession, challenge.id)).result.challenge.status));
  assert.deepEqual(replacementsStatus.sort(), ["active", "cancelled"]);
  await subject("verifier-created");
  assert.equal((await create(app.origin, "verifier-created", verifierSession)).viewerCode, undefined);

  await subject("expire", { ttl: 1 });
  const expired = await create(app.origin, "expire");
  await delay(1100);
  assert.equal((await verify(app.origin, verifierSession, expired.challenge.id, expired.viewerCode)).result.code, "OTP_EXPIRED");
  assert.equal((await get(app.origin, viewerSession, expired.challenge.id)).result.challenge.status, "expired");

  mobile = await chromium.launch();
  safari = await webkit.launch();
  const display = await mobile.newContext(devices["Pixel 7"]);
  const entry = await safari.newContext(devices["iPhone 13"]);
  await signIn(display, app.origin, viewerSession);
  await signIn(entry, app.origin, verifierSession);
  const displayPage = await display.newPage();
  const entryPage = await entry.newPage();

  async function browserHandoff(viewer, verifier, name, viewerToken, verifierToken, checkDenials = false) {
    await subject(name, { swapped: viewerToken === verifierSession });
    await viewer.goto(browserUrl(app.origin, "viewer", name));
    await viewer.getByRole("button", { name: "Start handoff" }).click();
    const group = viewer.getByRole("group", { name: /^One-time verification code: (\d *){4}$/ });
    const code = await group.textContent({ timeout: 8000 });
    const challengeId = new URL(viewer.url()).searchParams.get("challenge");
    if (checkDenials) {
      assert.equal((await verify(app.origin, viewerToken, challengeId, code)).status, 403);
      assert.equal((await verify(app.origin, outsiderSession, challengeId, code)).status, 403);
      assert.equal((await get(app.origin, outsiderSession, challengeId)).status, 403);
      assert.equal((await get(app.origin, otherTenantSession, challengeId)).status, 403);
      assert.equal((await verify(app.origin, undefined, challengeId, code)).status, 401);
      assert.equal((await get(app.origin, verifierToken, challengeId)).result.challenge.attemptCount, 0);
    }
    await verifier.goto(browserUrl(app.origin, "verifier", name, challengeId));
    assert.equal(await verifier.getByRole("group", { name: /^One-time verification code:/ }).count(), 0);
    const input = verifier.getByRole("textbox", { name: "Enter one-time verification code" });
    const button = verifier.getByRole("button", { name: "Verify" });
    assert.equal(await input.getAttribute("inputmode"), "numeric");
    assert.equal(await button.isDisabled(), true);
    await input.focus();
    await input.fill(wrongCode(code));
    await input.press("Enter");
    await verifier.getByRole("alert").filter({ hasText: "Invalid OTP code" }).waitFor();
    await input.fill(code);
    await input.press("Enter");
    await verifier.getByRole("status").filter({ hasText: "OTP verified" }).waitFor();
    await viewer.reload();
    await viewer.getByRole("status").filter({ hasText: "OTP verified" }).waitFor();
    assert.equal(await group.count(), 0);
    await verifier.reload();
    await verifier.getByRole("status").filter({ hasText: "OTP verified" }).waitFor();
    assert.equal(await input.count(), 0);
  }

  await browserHandoff(displayPage, entryPage, "mobile", viewerSession, verifierSession, true);
  await browserHandoff(entryPage, displayPage, "swapped", verifierSession, viewerSession);

  await subject("browser-expiry", { ttl: 2 });
  const browserExpired = await create(app.origin, "browser-expiry");
  await entryPage.goto(browserUrl(app.origin, "verifier", "browser-expiry", browserExpired.challenge.id));
  await entryPage.getByRole("timer").filter({ hasText: "OTP expired" }).waitFor();
  await entryPage.reload();
  await entryPage.getByRole("status").filter({ hasText: "OTP expired" }).waitFor();

  await subject("session-loss");
  const sessionLoss = await create(app.origin, "session-loss");
  await entryPage.goto(browserUrl(app.origin, "verifier", "session-loss", sessionLoss.challenge.id));
  const input = entryPage.getByRole("textbox", { name: "Enter one-time verification code" });
  await input.waitFor();
  await db.query("delete from sessions where token = $1", [verifierSession]);
  await input.fill(sessionLoss.viewerCode);
  await input.press("Enter");
  await entryPage.getByRole("alert").filter({ hasText: "Session expired. Sign in again." }).waitFor();
  await entryPage.reload();
  await entryPage.getByRole("alert").filter({ hasText: "Session expired. Sign in again." }).waitFor();
  const sessionChallenge = (await get(app.origin, viewerSession, sessionLoss.challenge.id)).result.challenge;
  assert.equal(sessionChallenge.attemptCount, 0);
  assert.equal(sessionChallenge.status, "active");

  const metadata = JSON.parse(await readFile(join(consumerModules, "@splitin", "in-app-otp", "package.json"), "utf8"));
  console.log("Packed OTP host passed with " + metadata.name + "@" + metadata.version + " on Node " + process.version);
  console.log(postgrestVersion + ", PostgreSQL " + dbVersion.server_version + ", Chromium " + mobile.version() + " (Pixel 7), WebKit " + safari.version() + " (iPhone 13)");
  console.log("Verified authorization, restart, expiry, replacement, attempt lock, concurrent redemption, session loss and accessible mobile entry.");
} finally {
  await Promise.allSettled([mobile?.close(), safari?.close(), ...[...workers].map(stopHost)]);
  await stopPostgrest();
  await db?.end();
  if (postgresqlStarted) run(join(pgBin, "pg_ctl"), ["-D", join(temp, "data"), "-m", "fast", "-w", "stop"]);
  await rm(temp, { recursive: true, force: true });
}
