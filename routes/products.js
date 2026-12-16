import { Router } from "express";
import { COLLECTIONS, getDb } from "../db.js";
import { optionalAuth, requireAuth, requireRoles } from "../middleware.js";
import {
  ApiError,
  PRODUCT_CATEGORIES,
  PRODUCT_STATUSES,
  asyncHandler,
  escapeRegExp,
  optionalString,
  paginatedResponse,
  parsePagination,
  requireString,
  toClientProduct,
  toObjectId,
} from "../lib/utils.js";

const router = Router();

function validatePrice(value) {
  const price = typeof value === "string" ? Number(value) : value;
  if (typeof price !== "number" || !Number.isFinite(price) || price <= 0 || price > 100000) {
    throw new ApiError(400, "VALIDATION_ERROR", "Price must be a number greater than 0.");
  }
  return Math.round(price * 100) / 100;
}

function validateCategory(value) {
  if (!PRODUCT_CATEGORIES.includes(value)) {
    throw new ApiError(
      400,
      "VALIDATION_ERROR",
      `Category must be one of: ${PRODUCT_CATEGORIES.join(", ")}.`
    );
  }
  return value;
}

function parseProductBody(body, { partial = false } = {}) {
  const out = {};
  if (!partial || body.name !== undefined) out.name = requireString(body.name, "Product name", { max: 120 });
  if (!partial || body.description !== undefined)
    out.description = requireString(body.description, "Description", { max: 2000 });
  if (!partial || body.price !== undefined) out.price = validatePrice(body.price);
  if (!partial || body.category !== undefined) out.category = validateCategory(body.category);
  if (!partial || body.image !== undefined) out.image = optionalString(body.image, { max: 1000 });
  return out;
}

// ---------- Public browsing (approved products only) ----------
router.get(
  "/",
  asyncHandler(async (req, res) => {
    const db = await getDb();
    const filter = { status: "approved" };

    if (req.query.category) filter.category = validateCategory(req.query.category);
    if (req.query.q) filter.name = { $regex: escapeRegExp(req.query.q), $options: "i" };

    const minPrice = req.query.minPrice !== undefined ? Number(req.query.minPrice) : undefined;
    const maxPrice = req.query.maxPrice !== undefined ? Number(req.query.maxPrice) : undefined;
    if (minPrice !== undefined || maxPrice !== undefined) {
      if ([minPrice, maxPrice].some((v) => v !== undefined && (!Number.isFinite(v) || v < 0))) {
        throw new ApiError(400, "VALIDATION_ERROR", "Price filters must be non-negative numbers.");
      }
      filter.price = {};
      if (minPrice !== undefined) filter.price.$gte = minPrice;
      if (maxPrice !== undefined) filter.price.$lte = maxPrice;
    }

    const sort =
      req.query.sort === "price_asc"
        ? { price: 1 }
        : req.query.sort === "price_desc"
          ? { price: -1 }
          : { createdAt: -1 };

    const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 12 });
    const col = db.collection(COLLECTIONS.products);
    const [items, total] = await Promise.all([
      col.find(filter, { sort, skip, limit }).toArray(),
      col.countDocuments(filter),
    ]);
    paginatedResponse(res, { items: items.map(toClientProduct), total, page, limit });
  })
);

// ---------- Vendor: my products ----------
router.get(
  "/mine",
  requireAuth,
  requireRoles("vendor"),
  asyncHandler(async (req, res) => {
    const db = await getDb();
    const { page, limit, skip } = parsePagination(req.query);
    const filter = { vendorId: req.userId };
    if (req.query.status) {
      if (!PRODUCT_STATUSES.includes(req.query.status)) {
        throw new ApiError(400, "VALIDATION_ERROR", "Invalid status filter.");
      }
      filter.status = req.query.status;
    }
    const col = db.collection(COLLECTIONS.products);
    const [items, total] = await Promise.all([
      col.find(filter, { sort: { createdAt: -1 }, skip, limit }).toArray(),
      col.countDocuments(filter),
    ]);
    paginatedResponse(res, { items: items.map(toClientProduct), total, page, limit });
  })
);

// ---------- Admin: approvals & all products ----------
router.get(
  "/admin/pending",
  requireAuth,
  requireRoles("admin"),
  asyncHandler(async (req, res) => {
    const db = await getDb();
    const { page, limit, skip } = parsePagination(req.query);
    const col = db.collection(COLLECTIONS.products);
    const filter = { status: "pending" };
    const [items, total] = await Promise.all([
      col.find(filter, { sort: { createdAt: 1 }, skip, limit }).toArray(),
      col.countDocuments(filter),
    ]);
    paginatedResponse(res, { items: items.map(toClientProduct), total, page, limit });
  })
);

router.get(
  "/admin",
  requireAuth,
  requireRoles("admin"),
  asyncHandler(async (req, res) => {
    const db = await getDb();
    const { page, limit, skip } = parsePagination(req.query);
    const filter = {};
    if (req.query.status) {
      if (!PRODUCT_STATUSES.includes(req.query.status)) {
        throw new ApiError(400, "VALIDATION_ERROR", "Invalid status filter.");
      }
      filter.status = req.query.status;
    }
    if (req.query.q) filter.name = { $regex: escapeRegExp(req.query.q), $options: "i" };
    const col = db.collection(COLLECTIONS.products);
    const [items, total] = await Promise.all([
      col.find(filter, { sort: { createdAt: -1 }, skip, limit }).toArray(),
      col.countDocuments(filter),
    ]);
    paginatedResponse(res, { items: items.map(toClientProduct), total, page, limit });
  })
);

router.patch(
  "/admin/:id/status",
  requireAuth,
  requireRoles("admin"),
  asyncHandler(async (req, res) => {
    const status = req.body?.status;
    if (!["approved", "rejected"].includes(status)) {
      throw new ApiError(400, "VALIDATION_ERROR", 'Status must be "approved" or "rejected".');
    }
    const db = await getDb();
    const result = await db.collection(COLLECTIONS.products).updateOne(
      { _id: toObjectId(req.params.id, "Product") },
      { $set: { status, updatedAt: new Date() } }
    );
    if (result.matchedCount === 0) throw new ApiError(404, "NOT_FOUND", "Product not found.");
    const doc = await db
      .collection(COLLECTIONS.products)
      .findOne({ _id: toObjectId(req.params.id, "Product") });
    res.json({ product: toClientProduct(doc) });
  })
);

// ---------- Vendor: create / edit / delete ----------
router.post(
  "/",
  requireAuth,
  requireRoles("vendor"),
  asyncHandler(async (req, res) => {
    // Premium gate is enforced here, on the server, using the fresh DB user.
    if (!req.currentUser.premium) {
      throw new ApiError(
        403,
        "PREMIUM_REQUIRED",
        "Vendor Premium is required to create products. Activate Premium first."
      );
    }
    const data = parseProductBody(req.body || {});
    const now = new Date();
    const doc = {
      ...data,
      vendorId: req.userId,
      vendorName: req.currentUser.name,
      vendorEmail: req.currentUser.email,
      vendorImage: req.currentUser.image,
      // Approval status is always server-set; any client-sent status is ignored.
      status: "pending",
      createdAt: now,
      updatedAt: now,
    };
    const db = await getDb();
    const { insertedId } = await db.collection(COLLECTIONS.products).insertOne(doc);
    res.status(201).json({ product: toClientProduct({ ...doc, _id: insertedId }) });
  })
);

router.get(
  "/:id",
  optionalAuth,
  asyncHandler(async (req, res) => {
    const db = await getDb();
    const doc = await db
      .collection(COLLECTIONS.products)
      .findOne({ _id: toObjectId(req.params.id, "Product") });
    if (!doc) throw new ApiError(404, "NOT_FOUND", "Product not found.");
    const visible =
      doc.status === "approved" ||
      (req.currentUser &&
        (req.currentUser.role === "admin" || String(doc.vendorId) === req.userId));
    if (!visible) throw new ApiError(404, "NOT_FOUND", "Product not found.");
    res.json({ product: toClientProduct(doc) });
  })
);

router.put(
  "/:id",
  requireAuth,
  requireRoles("vendor"),
  asyncHandler(async (req, res) => {
    const db = await getDb();
    const col = db.collection(COLLECTIONS.products);
    const existing = await col.findOne({ _id: toObjectId(req.params.id, "Product") });
    if (!existing || String(existing.vendorId) !== req.userId) {
      throw new ApiError(404, "NOT_FOUND", "Product not found.");
    }
    const changes = parseProductBody(req.body || {}, { partial: true });
    const materialKeys = ["name", "description", "price", "category", "image"];
    const changed = materialKeys.some(
      (k) => changes[k] !== undefined && changes[k] !== existing[k]
    );
    const nextStatus =
      existing.status === "rejected" || (existing.status === "approved" && changed)
        ? "pending"
        : existing.status;
    const updated = await col.findOneAndUpdate(
      { _id: existing._id },
      { $set: { ...changes, status: nextStatus, updatedAt: new Date() } },
      { returnDocument: "after" }
    );
    res.json({ product: toClientProduct(updated) });
  })
);

router.delete(
  "/:id",
  requireAuth,
  asyncHandler(async (req, res) => {
    const isVendor = req.currentUser.role === "vendor";
    const isAdmin = req.currentUser.role === "admin";
    if (!isVendor && !isAdmin) {
      throw new ApiError(403, "FORBIDDEN", "You cannot delete products.");
    }
    const db = await getDb();
    const col = db.collection(COLLECTIONS.products);
    const existing = await col.findOne({ _id: toObjectId(req.params.id, "Product") });
    if (!existing) throw new ApiError(404, "NOT_FOUND", "Product not found.");
    if (isVendor && String(existing.vendorId) !== req.userId) {
      throw new ApiError(404, "NOT_FOUND", "Product not found.");
    }
    await col.deleteOne({ _id: existing._id });
    res.json({ success: true });
  })
);

export default router;
