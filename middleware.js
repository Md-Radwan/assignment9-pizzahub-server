import { fromNodeHeaders } from "better-auth/node";
import { ObjectId } from "mongodb";
import { auth } from "./auth.js";
import { COLLECTIONS, getDb } from "./db.js";
import { ApiError, asyncHandler } from "./lib/utils.js";

// Resolve the Better Auth session for this request.
// Returns { user, session } or null when unauthenticated.
async function resolveSession(req) {
  try {
    const result = await auth.api.getSession({
      headers: fromNodeHeaders(req.headers),
    });
    return result?.user ? result : null;
  } catch {
    return null;
  }
}

// Better Auth ids are strings but the Mongo adapter may store _id as an
// ObjectId. Match either representation so lookups never miss.
export function buildUserIdQuery(userId) {
  const variants = [String(userId)];
  if (ObjectId.isValid(userId)) variants.push(new ObjectId(userId));
  return { _id: { $in: variants } };
}

// Load the authoritative user document straight from MongoDB. Role/premium
// decisions are always based on this document, never on client input or a
// potentially stale session payload.
export async function getFreshUser(userId) {
  const db = await getDb();
  return db.collection(COLLECTIONS.users).findOne(buildUserIdQuery(userId));
}

export function serializeUser(doc) {
  if (!doc) return null;
  return {
    id: String(doc._id),
    name: doc.name || "",
    email: doc.email || "",
    image: doc.image || null,
    role: doc.role || "user",
    premium: doc.premium === true,
    emailVerified: doc.emailVerified === true,
    createdAt: doc.createdAt || null,
  };
}

export const requireAuth = asyncHandler(async (req, res, next) => {
  const session = await resolveSession(req);
  if (!session) {
    throw new ApiError(401, "UNAUTHENTICATED", "You must be logged in to do that.");
  }
  req.sessionUser = session.user;
  req.userId = String(session.user.id || session.user._id);
  const fresh = await getFreshUser(req.userId);
  if (!fresh) {
    throw new ApiError(401, "UNAUTHENTICATED", "Your account could not be found.");
  }
  req.currentUser = serializeUser(fresh);
  next();
});

// Optional auth: attaches req.currentUser when a valid session exists,
// otherwise continues anonymously (used by public product detail).
export const optionalAuth = asyncHandler(async (req, res, next) => {
  const session = await resolveSession(req);
  if (session) {
    req.sessionUser = session.user;
    req.userId = String(session.user.id || session.user._id);
    const fresh = await getFreshUser(req.userId);
    req.currentUser = fresh ? serializeUser(fresh) : null;
  }
  next();
});

export function requireRoles(...roles) {
  return (req, res, next) => {
    if (!req.currentUser) {
      return next(new ApiError(401, "UNAUTHENTICATED", "You must be logged in to do that."));
    }
    if (!roles.includes(req.currentUser.role)) {
      return next(
        new ApiError(403, "FORBIDDEN", `This action requires one of these roles: ${roles.join(", ")}.`)
      );
    }
    next();
  };
}
