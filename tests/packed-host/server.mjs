import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import pg from "pg";
import {
  compareOtpCode, createDefaultOtpAuthorization, createSystemClock,
  generateNumericOtp, generateOtpId, hashOtpCode,
} from "@splitin/in-app-otp/server";
import { createOtpExpressHandler } from "@splitin/in-app-otp/adapters/express";
import { createOtpStore } from "./postgrest-client.mts";

const base = JSON.parse(process.env.OTP_FIXTURE_DATABASE);
const db = new pg.Pool(base);
const store = createOtpStore(process.env.OTP_FIXTURE_POSTGREST_URL, process.env.OTP_FIXTURE_POSTGREST_TOKEN);

const participantAllowed = createDefaultOtpAuthorization();
const handler = createOtpExpressHandler({
  getActor: (req) => req.actor,
  deps: {
    store,
    clock: createSystemClock(),
    generateCode: generateNumericOtp,
    generateId: generateOtpId,
    hashCode: hashOtpCode,
    compareCode: compareOtpCode,
    async authorize(context) {
      if (!participantAllowed(context)) return false;
      const key = context.challenge;
      const { rowCount } = await db.query(
        "select 1 from handoffs where subject_id = $1 and tenant_id = $2 and viewer_id = $3 and verifier_id = $4",
        [key.subjectId, key.tenantId, key.viewerUserId, key.verifierUserId],
      );
      return rowCount === 1;
    },
    async onEvent(event) {
      if (event.challenge.code || event.challenge.codeHash || event.challenge.plainCode) {
        throw new Error("The OTP service sent a secret to an event consumer");
      }
      await db.query("insert into handoff_events (challenge_id, event) values ($1, $2)", [event.challenge.id, event.type]);
    },
  },
});

function json(response, status, contents) {
  response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  response.end(JSON.stringify(contents));
}

const application = await readFile(new URL("./browser.js", import.meta.url));
const server = createServer(async (request, response) => {
  const path = new URL(request.url, "http://localhost").pathname;
  if (path === "/browser.js") {
    response.writeHead(200, { "Content-Type": "text/javascript" });
    response.end(application);
    return;
  }
  if (!path.startsWith("/otp/")) {
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    response.end(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
      <title>Handoff acceptance</title><style>
      body { font: 1rem system-ui; margin: 1rem; } main { max-width: 30rem; margin: auto; }
      input, button { font: inherit; padding: .65rem; margin: .3rem .3rem .3rem 0; }
      [role="group"] { font-size: 2rem; letter-spacing: .35em; }
      </style><div id="root"></div><script src="/browser.js" defer></script></html>`);
    return;
  }
  try {
    const session = request.headers.cookie?.match(/(?:^|;\s*)otp_fixture=([a-f0-9-]{36})(?:;|$)/)?.[1];
    const { rows } = session
      ? await db.query("select actor_id as id, tenant_id as \"tenantId\" from sessions where token = $1", [session])
      : { rows: [] };
    const [actor] = rows;
    if (!actor) {
      json(response, 401, { ok: false, code: "OTP_UNAUTHORIZED", message: "Session expired. Sign in again." });
      return;
    }
    let body;
    if (request.method === "POST") {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      body = JSON.parse(Buffer.concat(chunks).toString());
    }
    if (path === "/otp/challenges" && request.method === "POST") {
      const { rows: [subject] } = await db.query(
        'select viewer_id as "viewerUserId", verifier_id as "verifierUserId", ttl_seconds as "ttlSeconds", max_attempts as "maxAttempts" from handoffs where subject_id = $1 and tenant_id = $2',
        [body?.subjectId, actor.tenantId],
      );
      if (!subject) {
        json(response, 403, { ok: false, code: "OTP_UNAUTHORIZED", message: "You do not have access to this handoff." });
        return;
      }
      body = { ...subject, subjectId: body.subjectId, subjectType: "fixture_handoff", purpose: "fixture.pickup" };
    }
    await handler({ method: request.method, path, actor, body }, {
      setHeader: (key, value) => response.setHeader(key, value),
      status(code) { this.statusCode = code; return this; },
      json(value) { json(response, this.statusCode, value); },
    });
  } catch (error) {
    console.error(error);
    json(response, 500, { ok: false, message: "Fixture request failed" });
  }
});

server.listen(0, "127.0.0.1", () => process.send(server.address().port));
process.on("disconnect", () => server.close(async () => {
  await db.end();
}));
