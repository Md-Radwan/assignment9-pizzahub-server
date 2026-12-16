import { Router } from "express";
import { COLLECTIONS, getDb } from "../db.js";
import { requireAuth, requireRoles } from "../middleware.js";
import {
  ApiError,
  ORDER_STATUSES,
  asyncHandler,
  escapeRegExp,
  paginatedResponse,
  parsePagination,
  toClientOrder,
  toObjectId,
} from "../lib/utils.js";

const router = Router();

function validateStatusFilter(value) {
  if (value && !ORDER_STATUSES.includes(value)) {
    throw new ApiError(400, "VALIDATION_ERROR", "Invalid status filter.");
  }
  return value || null;
}

const TRANSITIONS = {
  accept: { from: ["pending"], to: "accepted" },
  cancel: { from: ["pending", "accepted"], to: "cancelled" },
  complete: { from: ["accepted"], to: "completed" },
};

// ---------- Customer: create order / my orders / cancel ----------
router.post(
  "/",
  requireAuth,
  requireRoles("user"),
  asyncHandler(async (req, res) => {
    const productId = req.body?.productId;
    const quantity = req.body?.quantity;
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 100) {
      throw new ApiError(400, "VALIDATION_ERROR", "Quantity must be a whole number between 1 and 100.");
    }
    const db = await getDb();
    const product = await db
      .collection(COLLECTIONS.products)
      .findOne({ _id: toObjectId(productId, "Product") });
    if (!product || product.status !== "approved") {
      throw new ApiError(404, "NOT_FOUND", "Product not found or not available for ordering.");
    }
    // Price and total are always computed from the stored product on the
    // server. Client-sent prices/totals are ignored.
    const price = product.price;
    const now = new Date();
    const doc = {
      customerId: req.userId,
      customerName: req.currentUser.name,
      customerEmail: req.currentUser.email,
      productId: String(product._id),
      productName: product.name,
      productImage: product.image,
      vendorId: String(product.vendorId),
      vendorName: product.vendorName,
      vendorEmail: product.vendorEmail,
      price,
      quantity,
      totalAmount: Math.round(price * quantity * 100) / 100,
      status: "pending",
      // Customer orders are fulfilled offline; no online payment is taken
      // and orders are never marked as financially paid.
      paymentMethod: "demo",
      createdAt: now,
      updatedAt: now,
    };
    const { insertedId } = await db.collection(COLLECTIONS.orders).insertOne(doc);
    res.status(201).json({ order: toClientOrder({ ...doc, _id: insertedId }) });
  })
);

router.get(
  "/mine",
  requireAuth,
  asyncHandler(async (req, res) => {
    const db = await getDb();
    const { page, limit, skip } = parsePagination(req.query);
    const filter = { customerId: req.userId };
    const status = validateStatusFilter(req.query.status);
    if (status) filter.status = status;
    const col = db.collection(COLLECTIONS.orders);
    const [items, total] = await Promise.all([
      col.find(filter, { sort: { createdAt: -1 }, skip, limit }).toArray(),
      col.countDocuments(filter),
    ]);
    paginatedResponse(res, { items: items.map(toClientOrder), total, page, limit });
  })
);

router.patch(
  "/mine/:id/cancel",
  requireAuth,
  asyncHandler(async (req, res) => {
    const db = await getDb();
    const col = db.collection(COLLECTIONS.orders);
    const order = await col.findOne({ _id: toObjectId(req.params.id, "Order") });
    if (!order || String(order.customerId) !== req.userId) {
      throw new ApiError(404, "NOT_FOUND", "Order not found.");
    }
    if (order.status !== "pending") {
      throw new ApiError(409, "INVALID_TRANSITION", `Only pending orders can be cancelled by the customer (current: ${order.status}).`);
    }
    const updated = await col.findOneAndUpdate(
      { _id: order._id },
      { $set: { status: "cancelled", updatedAt: new Date() } },
      { returnDocument: "after" }
    );
    res.json({ order: toClientOrder(updated) });
  })
);

// ---------- Vendor: incoming orders ----------
router.get(
  "/vendor",
  requireAuth,
  requireRoles("vendor"),
  asyncHandler(async (req, res) => {
    const db = await getDb();
    const { page, limit, skip } = parsePagination(req.query);
    const filter = { vendorId: req.userId };
    const status = validateStatusFilter(req.query.status);
    if (status) filter.status = status;
    const col = db.collection(COLLECTIONS.orders);
    const [items, total] = await Promise.all([
      col.find(filter, { sort: { createdAt: -1 }, skip, limit }).toArray(),
      col.countDocuments(filter),
    ]);
    paginatedResponse(res, { items: items.map(toClientOrder), total, page, limit });
  })
);

router.patch(
  "/vendor/:id/:action",
  requireAuth,
  requireRoles("vendor"),
  asyncHandler(async (req, res) => {
    const transition = TRANSITIONS[req.params.action];
    if (!transition) throw new ApiError(400, "VALIDATION_ERROR", "Unknown action.");
    const db = await getDb();
    const col = db.collection(COLLECTIONS.orders);
    const order = await col.findOne({ _id: toObjectId(req.params.id, "Order") });
    if (!order || String(order.vendorId) !== req.userId) {
      throw new ApiError(404, "NOT_FOUND", "Order not found.");
    }
    if (!transition.from.includes(order.status)) {
      throw new ApiError(
        409,
        "INVALID_TRANSITION",
        `Cannot ${req.params.action} an order with status "${order.status}".`
      );
    }
    const updated = await col.findOneAndUpdate(
      { _id: order._id, status: order.status },
      { $set: { status: transition.to, updatedAt: new Date() } },
      { returnDocument: "after" }
    );
    if (!updated) {
      throw new ApiError(409, "INVALID_TRANSITION", "Order status changed concurrently. Refresh and try again.");
    }
    res.json({ order: toClientOrder(updated) });
  })
);

// ---------- Admin: all orders ----------
router.get(
  "/admin",
  requireAuth,
  requireRoles("admin"),
  asyncHandler(async (req, res) => {
    const db = await getDb();
    const { page, limit, skip } = parsePagination(req.query);
    const filter = {};
    const status = validateStatusFilter(req.query.status);
    if (status) filter.status = status;
    if (req.query.q) {
      const rx = { $regex: escapeRegExp(req.query.q), $options: "i" };
      filter.$or = [{ customerEmail: rx }, { customerName: rx }, { productName: rx }, { vendorEmail: rx }];
    }
    const col = db.collection(COLLECTIONS.orders);
    const [items, total] = await Promise.all([
      col.find(filter, { sort: { createdAt: -1 }, skip, limit }).toArray(),
      col.countDocuments(filter),
    ]);
    paginatedResponse(res, { items: items.map(toClientOrder), total, page, limit });
  })
);

export default router;
