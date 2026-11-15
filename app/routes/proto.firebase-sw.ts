// ─── PROTOTYPE — throwaway (issue #9) ───
// Serves /firebase-messaging-sw.js with the public Firebase config injected
// from env, so no keys are committed and "unconfigured" serves an inert worker.
// A service worker must be a classic script, so it pulls Firebase via the
// compat CDN (importScripts) rather than a bundled module. DELETE with the spike.

import type { Route } from "./+types/proto.firebase-sw";
import { protoConfig } from "~/lib/proto-knock.server";

export async function loader(_: Route.LoaderArgs) {
  const cfg = protoConfig();

  const firebaseConfig = JSON.stringify({
    apiKey: cfg.firebase.apiKey,
    authDomain: cfg.firebase.authDomain,
    projectId: cfg.firebase.projectId,
    messagingSenderId: cfg.firebase.messagingSenderId,
    appId: cfg.firebase.appId,
  });

  const body = cfg.configured
    ? `// Generated service worker for the push-validation spike (issue #9).
importScripts("https://www.gstatic.com/firebasejs/10.12.2/firebase-app-compat.js");
importScripts("https://www.gstatic.com/firebasejs/10.12.2/firebase-messaging-compat.js");

firebase.initializeApp(${firebaseConfig});
const messaging = firebase.messaging();

// Activate updated workers immediately and take control of open tabs, so SW
// edits take effect on reload (not "waiting") and WindowClient.navigate works.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

// Fires when a push arrives while every Cadence tab is backgrounded or closed.
// Knock sends a *notification* message, which the SDK auto-displays, so we do
// NOT show a second one here — we only log, and we manually show for a rare
// data-only payload. (Whether a duplicate appears anyway is exactly what the
// spike is measuring; the log makes it visible.)
messaging.onBackgroundMessage((payload) => {
  console.log("[sw] onBackgroundMessage", payload);
  const hasNotification = Boolean(payload && payload.notification);
  if (!hasNotification) {
    const data = (payload && payload.data) || {};
    self.registration.showNotification(data.title || "Cadence", {
      body: data.body || "You have a new notification",
      data: { link: "/courses" },
    });
  }
});

// Click focuses an existing Cadence tab (navigating it to the catalog) or opens
// a new one — the "focus-or-open at the catalog deep-link" behaviour.
self.addEventListener("notificationclick", (event) => {
  console.log("[sw] notificationclick", event.notification && event.notification.data);
  event.notification.close();
  const origin = self.location.origin;
  const target = origin + "/courses";
  event.waitUntil(
    (async () => {
      const wins = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });
      for (const win of wins) {
        if (win.url && win.url.indexOf(origin) === 0) {
          try {
            await win.focus();
          } catch (e) {}
          if ("navigate" in win) {
            try {
              await win.navigate(target);
            } catch (e) {}
          }
          return;
        }
      }
      await self.clients.openWindow(target);
    })()
  );
});
`
    : `// Push not provisioned (missing env keys) — inert worker for the spike.
self.addEventListener("install", () => self.skipWaiting());
`;

  return new Response(body, {
    headers: {
      "Content-Type": "text/javascript; charset=utf-8",
      // Allow the worker to control the whole origin even though it is served
      // from this route path.
      "Service-Worker-Allowed": "/",
      "Cache-Control": "no-store",
    },
  });
}
