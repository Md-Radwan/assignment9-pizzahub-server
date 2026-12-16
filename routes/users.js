import { Router } from "express";
import { COLLECTIONS, getDb } from "../db.js";
import { buildUserIdQuery, requireAuth, serializeUser } from "../middleware.js";
import { ApiError, asyncHandler } from "../lib/utils.js";

const router = Router();

// Current authenticated user, always read fresh from MongoDB so role and
// premium changes (e.g. manual admin promotion) apply immediately.
router.get(
  "/me",
  requireAuth,
  asyncHandler(async (req, res) => {
    res.json({ user: req.currentUser });
  })
);

// Claim the "vendor" role for the signed-in account.
// This is the ONLY role transition a client can ever trigger: it mirrors the
// signup form's User/Vendor choice, is verified against the session, and can
// never grant "admin". Admin promotion is done manually in MongoDB.
router.post(
  "/claim-role",
  requireAuth,
  asyncHandler(async (req, res) => {
    const requested = req.body?.role;
    if (requested !== "vendor") {
      throw new ApiError(
        400,
        "INVALID_ROLE",
        'Only the "vendor" role can be claimed. Admin accounts are granted manually.'
      );
    }
    if (req.currentUser.role === "admin") {
      throw new ApiError(403, "FORBIDDEN", "Admin accounts cannot change role.");
    }
    if (req.currentUser.role !== "vendor") {
      const db = await getDb();
      await db
        .collection(COLLECTIONS.users)
        .updateOne(buildUserIdQuery(req.userId), { $set: { role: "vendor" } });
    }
    res.json({ user: { ...req.currentUser, role: "vendor" } });
  })
);

export default router;
