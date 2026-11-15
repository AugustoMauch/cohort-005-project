// ─── PROTOTYPE — throwaway (issue #9) ───
// Server-side Knock calls for the push-validation spike. The `.server.ts`
// suffix keeps @knocklabs/node (and KNOCK_API_KEY) out of the client bundle,
// mirroring mailer.server.ts. DELETE with the rest of the spike.

import Knock from "@knocklabs/node";

// The one representative workflow #7 provisioned (batch -> feed -> push).
export const PROTO_WORKFLOW_KEY = "new-enrollment";

export type ProtoConfig = {
  configured: boolean;
  knockPublicKey: string;
  feedChannelId: string;
  fcmChannelId: string;
  firebase: {
    apiKey: string;
    authDomain: string;
    projectId: string;
    messagingSenderId: string;
    appId: string;
  };
  vapidKey: string;
};

// Everything the client needs, read once server-side. `configured` is false if
// any key is missing — the spike then renders a "not provisioned" notice
// instead of half-wiring, echoing #6's "unconfigured = no-op".
export function protoConfig(): ProtoConfig {
  const env = process.env;
  const keys = [
    "KNOCK_PUBLIC_API_KEY",
    "KNOCK_API_KEY",
    "KNOCK_FEED_CHANNEL_ID",
    "KNOCK_FCM_CHANNEL_ID",
    "FIREBASE_API_KEY",
    "FIREBASE_AUTH_DOMAIN",
    "FIREBASE_PROJECT_ID",
    "FIREBASE_MESSAGING_SENDER_ID",
    "FIREBASE_APP_ID",
    "FIREBASE_VAPID_KEY",
  ];
  const configured = keys.every((k) => Boolean(env[k]));

  return {
    configured,
    knockPublicKey: env.KNOCK_PUBLIC_API_KEY ?? "",
    feedChannelId: env.KNOCK_FEED_CHANNEL_ID ?? "",
    fcmChannelId: env.KNOCK_FCM_CHANNEL_ID ?? "",
    firebase: {
      apiKey: env.FIREBASE_API_KEY ?? "",
      authDomain: env.FIREBASE_AUTH_DOMAIN ?? "",
      projectId: env.FIREBASE_PROJECT_ID ?? "",
      messagingSenderId: env.FIREBASE_MESSAGING_SENDER_ID ?? "",
      appId: env.FIREBASE_APP_ID ?? "",
    },
    vapidKey: env.FIREBASE_VAPID_KEY ?? "",
  };
}

function client() {
  return new Knock({ apiKey: process.env.KNOCK_API_KEY });
}

// Knock recipient id = the DevUI user id, as a string (the #6 decision).
const rid = (userId: number) => String(userId);

// Identify (upsert) the user, then bind this browser's FCM token to them on the
// FCM channel. If a previous user held this same token, unset it there first —
// that is the "re-point on user switch" behaviour: one browser = one recipient.
export async function bindToken(opts: {
  userId: number;
  name: string;
  email: string;
  token: string;
  previousUserId?: number | null;
}) {
  const knock = client();

  if (opts.previousUserId && opts.previousUserId !== opts.userId) {
    await knock.users
      .unsetChannelData(rid(opts.previousUserId), process.env.KNOCK_FCM_CHANNEL_ID!)
      .catch(() => {
        // The previous user may have no channel data yet; ignore.
      });
  }

  await knock.users.update(rid(opts.userId), {
    name: opts.name,
    email: opts.email,
  });

  await knock.users.setChannelData(
    rid(opts.userId),
    process.env.KNOCK_FCM_CHANNEL_ID!,
    { data: { tokens: [opts.token] } }
  );
}

// How many FCM tokens Knock currently holds for this user — lets the spike show
// that a switch really did move the binding (old user drops to 0 tokens).
export async function tokenCount(userId: number): Promise<number> {
  const knock = client();
  try {
    const data = await knock.users.getChannelData(
      rid(userId),
      process.env.KNOCK_FCM_CHANNEL_ID!
    );
    const tokens = (data as { data?: { tokens?: unknown[] } })?.data?.tokens;
    return Array.isArray(tokens) ? tokens.length : 0;
  } catch {
    return 0; // 404 = no channel data for this user.
  }
}

// Fire the workflow `count` times back-to-back for one recipient. count=1 is a
// normal trigger; count>1 is the burst that should collapse to a single push
// via the workflow's batch step. Returns the run ids actually produced.
export async function trigger(opts: {
  userId: number;
  name: string;
  email: string;
  count: number;
}): Promise<string[]> {
  const knock = client();
  const runIds: string[] = [];

  for (let i = 0; i < opts.count; i++) {
    const res = await knock.workflows.trigger(PROTO_WORKFLOW_KEY, {
      recipients: [{ id: rid(opts.userId), name: opts.name, email: opts.email }],
      data: {
        // Representative payload. The real template's variables are a build-time
        // concern; the spike only proves the message is delivered.
        course_title: "Prototype Course",
        student_name: opts.name,
        burst_index: i + 1,
        burst_size: opts.count,
      },
    });
    if (res?.workflow_run_id) runIds.push(res.workflow_run_id);
  }

  return runIds;
}
