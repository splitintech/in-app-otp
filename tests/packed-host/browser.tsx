import { createRoot } from "react-dom/client";
import { createOtpRestClient } from "@splitin/in-app-otp/adapters/rest";
import {
  OtpCodeDisplay, OtpCountdown, OtpEntryForm, OtpStatusBanner, useOtpCountdown, useOtpEntry, useOtpViewer,
} from "@splitin/in-app-otp/react";

const client = createOtpRestClient({ baseUrl: location.origin });
const route = new URL(location.href);
const subjectId = route.searchParams.get("subject") ?? "";
const role = route.searchParams.get("role");
const challengeId = route.searchParams.get("challenge") ?? "";

function App() {
  const state = useOtpViewer({ client, challengeId, autoStart: Boolean(challengeId) });
  const entry = useOtpEntry({ client, challengeId });
  const countdown = useOtpCountdown({ expiresAt: state.challenge?.expiresAt });
  const active = state.challenge?.status === "active" && !countdown.expired;

  async function create() {
    // The fixture host obtains the actual participants, tenant and policy from its subject.
    const challenge = await state.create({
      subjectId, tenantId: "assigned-by-host", purpose: "assigned-by-host", subjectType: "assigned-by-host",
      viewerUserId: "assigned-by-host", verifierUserId: "assigned-by-host",
    });
    route.searchParams.set("challenge", challenge.id);
    history.replaceState({}, "", route);
  }

  return (
    <main>
      <h1>{role === "viewer" ? "Show one-time code" : "Enter one-time code"}</h1>
      {role === "viewer" && !state.challenge && !challengeId &&
        <button onClick={() => void create().catch(() => undefined)}>Start handoff</button>}
      {role === "viewer" && state.challenge &&
        <OtpCodeDisplay code={active ? state.challenge.code : undefined} />}
      {role === "verifier" && active &&
        <OtpEntryForm
          value={entry.value}
          onChange={entry.setValue}
          onSubmit={async () => {
            try { await entry.verify(); } catch { /* The form shows the request error. */ }
            await state.refresh().catch(() => undefined);
          }}
          error={entry.error?.message}
        />}
      <OtpStatusBanner challenge={state.challenge} error={state.error} />
      {state.challenge?.status === "active" && <OtpCountdown expiresAt={state.challenge.expiresAt} />}
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
