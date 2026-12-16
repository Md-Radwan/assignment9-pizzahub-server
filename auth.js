import { betterAuth } from "better-auth";
import { mongodbAdapter } from "@better-auth/mongo-adapter";
import { authDb, mongoClient } from "./db.js";

const ALLOWED_ROLES = ["user", "vendor", "admin"];

// Better Auth server config. Mounted on the Express server (NOT in Next.js):
//   app.all("/api/auth/*splat", toNodeHandler(auth))
// The frontend auth client points at this server's URL.
//
// Security posture for role/premium:
// - Both are `input: false` additional fields, so Better Auth itself rejects
//   any client attempt to set them at signup or via update-user.
// - role defaults to "user". A signed-in user may claim "vendor" once via
//   POST /api/users/claim-role (server-verified, user -> vendor only).
// - "admin" can only be granted by editing MongoDB directly (see docs).
// - premium defaults to false and is flipped to true ONLY by the Stripe
//   verify-payment endpoint after independent verification with Stripe.
export const auth = betterAuth({
  secret: process.env.BETTER_AUTH_SECRET,
  baseURL: process.env.BETTER_AUTH_URL,
  trustedOrigins: [process.env.CLIENT_URL],
  // Frontend and API are on different sites in production
  // (*-client.vercel.app -> *-server.vercel.app), so the default
  // SameSite=Lax session cookie is never sent on cross-site fetch requests
  // and the dashboard instantly bounces back to /login. Cross-site cookies
  // require SameSite=None + Secure (HTTPS in production; localhost is a
  // secure context in browsers, so local dev keeps working too).
  advanced: {
    defaultCookieAttributes: {
      sameSite: "none",
      secure: true,
    },
  },
  database: mongodbAdapter(authDb, { client: mongoClient }),
  emailAndPassword: {
    enabled: true,
  },
  socialProviders: {
    google: {
      clientId: process.env.GOOGLE_CLIENT_ID,
      clientSecret: process.env.GOOGLE_CLIENT_SECRET,
    },
  },
  user: {
    additionalFields: {
      role: {
        type: "string",
        required: false,
        defaultValue: "user",
        input: false,
      },
      premium: {
        type: "boolean",
        required: false,
        defaultValue: false,
        input: false,
      },
    },
  },
  databaseHooks: {
    user: {
      create: {
        before: async (user) => ({
          data: {
            ...user,
            role: ALLOWED_ROLES.includes(user.role) ? user.role : "user",
            premium: false,
          },
        }),
      },
    },
  },
});
