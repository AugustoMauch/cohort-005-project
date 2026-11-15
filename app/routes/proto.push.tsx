// ─── PROTOTYPE — throwaway (issue #9) ───
// End-to-end push-validation spike. NOT wired into the real app; reachable only
// at /proto/push. Proves the Knock + Firebase path before the build commits.
// DELETE this file, proto.firebase-sw.ts, proto-knock.server.ts, the routes.ts
// entries, and the four npm deps when done.

import { useEffect, useRef, useState } from "react";
import { useFetcher } from "react-router";
import { toast } from "sonner";
import {
  KnockProvider,
  KnockFeedProvider,
  NotificationIconButton,
  NotificationFeedPopover,
} from "@knocklabs/react";
import "@knocklabs/react/dist/index.css";
import type { Route } from "./+types/proto.push";
import { getCurrentUserId } from "~/lib/session";
import { db } from "~/db";
import { users } from "~/db/schema";
import { eq } from "drizzle-orm";
import {
  protoConfig,
  bindToken,
  trigger,
  tokenCount,
} from "~/lib/proto-knock.server";

export async function loader({ request }: Route.LoaderArgs) {
  const cfg = protoConfig();
  const userId = await getCurrentUserId(request);
  const user = userId
    ? db.select().from(users).where(eq(users.id, userId)).get()
    : null;

  return {
    cfg: {
      configured: cfg.configured,
      knockPublicKey: cfg.knockPublicKey,
      feedChannelId: cfg.feedChannelId,
      firebase: cfg.firebase,
      vapidKey: cfg.vapidKey,
    },
    currentUser: user
      ? { id: user.id, name: user.name, email: user.email, role: user.role }
      : null,
    boundTokenCount: user ? await tokenCount(user.id) : 0,
  };
}

export async function action({ request }: Route.ActionArgs) {
  const userId = await getCurrentUserId(request);
  if (!userId) {
    return { ok: false, message: "No DevUI user selected." };
  }
  const user = db.select().from(users).where(eq(users.id, userId)).get();
  if (!user) return { ok: false, message: "User not found." };

  const form = await request.formData();
  const intent = String(form.get("intent"));

  try {
    if (intent === "bind-token") {
      const token = String(form.get("token"));
      const prevRaw = String(form.get("previousUserId") ?? "");
      const previousUserId = prevRaw ? Number(prevRaw) : null;
      await bindToken({
        userId: user.id,
        name: user.name,
        email: user.email,
        token,
        previousUserId,
      });
      return { ok: true, message: `Token bound to ${user.name} (id ${user.id}).` };
    }

    if (intent === "trigger" || intent === "burst") {
      const count = intent === "burst" ? 5 : 1;
      const runIds = await trigger({
        userId: user.id,
        name: user.name,
        email: user.email,
        count,
      });
      return {
        ok: true,
        message: `Fired ${count} trigger(s) for ${user.name}. Run ids: ${runIds.join(", ")}`,
      };
    }

    return { ok: false, message: `Unknown intent: ${intent}` };
  } catch (err) {
    return {
      ok: false,
      message: `Knock error: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

type LoaderData = Awaited<ReturnType<typeof loader>>;

export default function ProtoPush({ loaderData }: Route.ComponentProps) {
  const { cfg, currentUser, boundTokenCount } = loaderData;
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  if (!cfg.configured) {
    return (
      <Shell>
        <p className="text-red-600">
          Push is not provisioned — one or more env keys are missing. Run{" "}
          <code>scripts/provision-notifications.sh</code> (issue #7) first.
        </p>
      </Shell>
    );
  }

  if (!currentUser) {
    return (
      <Shell>
        <p className="text-red-600">
          No DevUI user selected. Pick one in the floating DevUI panel
          (bottom-right), then reload.
        </p>
      </Shell>
    );
  }

  return (
    <Shell>
      {mounted ? (
        <SpikeBody
          cfg={cfg}
          currentUser={currentUser}
          boundTokenCount={boundTokenCount}
        />
      ) : (
        <p>Loading spike…</p>
      )}
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="mx-auto max-w-2xl space-y-6 p-8">
      <header>
        <h1 className="text-2xl font-bold">Push validation spike · #9</h1>
        <p className="text-sm text-gray-500">
          Throwaway. Proves Knock web push works end-to-end in Cadence’s
          localhost / DevUI-identity environment.
        </p>
      </header>
      {children}
    </div>
  );
}

function SpikeBody({
  cfg,
  currentUser,
  boundTokenCount,
}: {
  cfg: LoaderData["cfg"];
  currentUser: NonNullable<LoaderData["currentUser"]>;
  boundTokenCount: number;
}) {
  const [permission, setPermission] = useState<string>("default");
  const [swState, setSwState] = useState<string>("not registered");
  const [token, setToken] = useState<string>("");
  const [log, setLog] = useState<string[]>([]);
  const messagingRef = useRef<unknown>(null);

  const addLog = (line: string) =>
    setLog((l) => [`${new Date().toLocaleTimeString()}  ${line}`, ...l].slice(0, 30));

  // Single-fetch: hit the action through RR's fetcher, not a raw fetch (a plain
  // POST to a route returns the HTML document, not the action's JSON).
  const fetcher = useFetcher<typeof action>();
  useEffect(() => {
    if (fetcher.data && "message" in fetcher.data) addLog(fetcher.data.message);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fetcher.data]);

  useEffect(() => {
    if (typeof Notification !== "undefined") setPermission(Notification.permission);
  }, []);

  // If permission is already granted (e.g. after a user switch + reload), wire
  // up the foreground handler without re-asking, so foreground pushes still toast.
  useEffect(() => {
    if (typeof Notification === "undefined") return;
    if (Notification.permission === "granted") {
      void initMessaging(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function initMessaging(attachOnly: boolean) {
    const reg = await navigator.serviceWorker.register("/firebase-messaging-sw.js");
    setSwState(`registered (scope ${reg.scope})`);
    await navigator.serviceWorker.ready;

    const { initializeApp, getApps } = await import("firebase/app");
    const { getMessaging, getToken, onMessage } = await import("firebase/messaging");
    const app = getApps()[0] ?? initializeApp(cfg.firebase);
    const messaging = getMessaging(app);
    messagingRef.current = messaging;

    // Foreground: show an in-app toast and let the system notification stay
    // suppressed (the browser does not auto-display while the tab is focused).
    onMessage(messaging, (payload) => {
      addLog(`FOREGROUND onMessage: ${JSON.stringify(payload.notification ?? payload.data)}`);
      toast(payload.notification?.title ?? "Cadence", {
        description: payload.notification?.body ?? "New notification (foreground)",
      });
    });

    if (attachOnly) {
      addLog("Re-attached foreground handler (permission already granted).");
      return null;
    }

    const fcmToken = await getToken(messaging, {
      vapidKey: cfg.vapidKey,
      serviceWorkerRegistration: reg,
    });
    setToken(fcmToken);
    addLog(`Got FCM token …${fcmToken.slice(-12)}`);
    return fcmToken;
  }

  async function enable() {
    try {
      const perm = await Notification.requestPermission();
      setPermission(perm);
      addLog(`Permission: ${perm}`);
      if (perm !== "granted") return;

      const fcmToken = await initMessaging(false);
      if (!fcmToken) return;

      const prev = localStorage.getItem("proto_bound_user");
      fetcher.submit(
        { intent: "bind-token", token: fcmToken, previousUserId: prev ?? "" },
        { method: "post" }
      );
      localStorage.setItem("proto_bound_user", String(currentUser.id));
    } catch (err) {
      addLog(`ERROR: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  function fire(intent: "trigger" | "burst") {
    fetcher.submit({ intent }, { method: "post" });
  }

  return (
    <div className="space-y-6">
      <section className="rounded-lg border p-4">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="font-semibold">In-app feed (the shared item)</h2>
          <KnockProvider
            apiKey={cfg.knockPublicKey}
            user={{ id: String(currentUser.id) }}
          >
            <KnockFeedProvider feedId={cfg.feedChannelId}>
              <FeedBell />
            </KnockFeedProvider>
          </KnockProvider>
        </div>
        <p className="text-xs text-gray-500">
          Bell + popover render the same feed item a push comes from. Open it
          after triggering.
        </p>
      </section>

      <section className="rounded-lg border p-4 text-sm">
        <h2 className="mb-2 font-semibold">State</h2>
        <dl className="grid grid-cols-2 gap-1">
          <dt className="text-gray-500">DevUI user</dt>
          <dd>
            {currentUser.name} · id {currentUser.id} · {currentUser.role}
          </dd>
          <dt className="text-gray-500">Notification permission</dt>
          <dd>{permission}</dd>
          <dt className="text-gray-500">Service worker</dt>
          <dd>{swState}</dd>
          <dt className="text-gray-500">FCM token (this session)</dt>
          <dd>{token ? `…${token.slice(-12)}` : "—"}</dd>
          <dt className="text-gray-500">Tokens Knock holds for this user</dt>
          <dd>{boundTokenCount} (at page load)</dd>
        </dl>
      </section>

      <section className="flex flex-wrap gap-3">
        <button
          onClick={enable}
          className="rounded bg-black px-4 py-2 text-white"
        >
          Enable notifications (soft-ask + bind)
        </button>
        <button
          onClick={() => fire("trigger")}
          className="rounded border px-4 py-2"
        >
          Trigger 1
        </button>
        <button
          onClick={() => fire("burst")}
          className="rounded border px-4 py-2"
        >
          Trigger burst (5 rapid)
        </button>
      </section>

      <section className="rounded-lg border bg-amber-50 p-4 text-sm">
        <h2 className="mb-1 font-semibold">Re-point test</h2>
        <p>
          Switch users in the DevUI panel (bottom-right). The page reloads. Click{" "}
          <strong>Enable notifications</strong> again — the token moves to the new
          user and is unset from the old one. Then trigger: only the current user
          should get a push.
        </p>
      </section>

      <section className="rounded-lg border p-4">
        <h2 className="mb-2 font-semibold">Log</h2>
        <ul className="space-y-1 font-mono text-xs">
          {log.length === 0 ? (
            <li className="text-gray-400">nothing yet</li>
          ) : (
            log.map((l, i) => <li key={i}>{l}</li>)
          )}
        </ul>
      </section>
    </div>
  );
}

function FeedBell() {
  const [isVisible, setIsVisible] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  return (
    <>
      <NotificationIconButton
        ref={ref}
        onClick={() => setIsVisible((v) => !v)}
      />
      <NotificationFeedPopover
        buttonRef={ref}
        isVisible={isVisible}
        onClose={() => setIsVisible(false)}
      />
    </>
  );
}
