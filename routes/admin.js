import { Router } from "express";
import { COLLECTIONS, getDb } from "../db.js";
import { requireAuth, requireRoles, serializeUser } from "../middleware.js";
import {
  ApiError,
  asyncHandler,
  escapeRegExp,
  paginatedResponse,
  parsePagination,
  toObjectId,
} from "../lib/utils.js";

const router = Router();
const adminOnly = [requireAuth, requireRoles("admin")];

// Safe public projection — never expose password hashes, tokens, or
// provider account secrets (those live in the "account" collection, which
// this API never reads).
const USER_PROJECTION = {
  _id: 1,
  name: 1,
  email: 1,
  image: 1,
  role: 1,
  premium: 1,
  emailVerified: 1,
  createdAt: 1,
};

router.get(
  "/users",
  ...adminOnly,
  asyncHandler(async (req, res) => {
    const db = await getDb();
    const { page, limit, skip } = parsePagination(req.query);
    const filter = {};

    if (req.query.q) {
      const rx = { $regex: escapeRegExp(req.query.q), $options: "i" };
      filter.$or = [{ name: rx }, { email: rx }];
    }
    if (req.query.role) {
      if (!["user", "vendor", "admin"].includes(req.query.role)) {
        throw new ApiError(400, "VALIDATION_ERROR", "Invalid role filter.");
      }
      filter.role = req.query.role;
    }
    if (req.query.premium === "true") filter.premium = true;
    if (req.query.premium === "false") filter.premium = { $ne: true };

    const col = db.collection(COLLECTIONS.users);
    const [items, total] = await Promise.all([
      col.find(filter, { projection: USER_PROJECTION, sort: { createdAt: -1 }, skip, limit }).toArray(),
      col.countDocuments(filter),
    ]);
    paginatedResponse(res, {
      items: items.map((u) => ({ ...serializeUser(u), createdAt: u.createdAt })),
      total,
      page,
      limit,
    });
  })
);

router.get(
  "/users/:id",
  ...adminOnly,
  asyncHandler(async (req, res) => {
    const db = await getDb();
    const user =
      (await db
        .collection(COLLECTIONS.users)
        .findOne({ _id: toObjectId(req.params.id, "User") }, { projection: USER_PROJECTION })) ||
      (await db
        .collection(COLLECTIONS.users)
        .findOne({ _id: req.params.id }, { projection: USER_PROJECTION }));
    if (!user) throw new ApiError(404, "NOT_FOUND", "User not found.");

    const userId = String(user._id);
    const [productCount, orderCount, paymentCount] = await Promise.all([
      db.collection(COLLECTIONS.products).countDocuments({ vendorId: userId }),
      db.collection(COLLECTIONS.orders).countDocuments({
        $or: [{ customerId: userId }, { vendorId: userId }],
      }),
      db.collection(COLLECTIONS.payments).countDocuments({ userId }),
    ]);

    res.json({
      user: serializeUser(user),
      stats: { products: productCount, orders: orderCount, payments: paymentCount },
    });
  })
);

router.get(
  "/payments",
  ...adminOnly,
  asyncHandler(async (req, res) => {
    const db = await getDb();
    const { page, limit, skip } = parsePagination(req.query);
    const filter = {};
    if (req.query.q) {
      const rx = { $regex: escapeRegExp(req.query.q), $options: "i" };
      filter.$or = [{ userEmail: rx }, { userName: rx }, { checkoutSessionId: rx }];
    }
    if (req.query.status) filter.status = req.query.status;
    const col = db.collection(COLLECTIONS.payments);
    const [items, total] = await Promise.all([
      col.find(filter, { sort: { createdAt: -1 }, skip, limit }).toArray(),
      col.countDocuments(filter),
    ]);
    paginatedResponse(res, {
      items: items.map((p) => ({ ...p, _id: String(p._id) })),
      total,
      page,
      limit,
    });
  })
);

export default router;
