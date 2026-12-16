import { Router } from "express";
import { COLLECTIONS, getDb } from "../db.js";
import { requireAuth, requireRoles } from "../middleware.js";
import { asyncHandler, toClientOrder } from "../lib/utils.js";

const router = Router();

async function orderCounts(col, filterBy) {
  const statuses = ["pending", "accepted", "cancelled", "completed"];
  const counts = await Promise.all(
    statuses.map((s) => col.countDocuments({ ...filterBy, status: s }))
  );
  return {
    totalOrders: counts.reduce((a, b) => a + b, 0),
    pendingOrders: counts[0],
    acceptedOrders: counts[1],
    cancelledOrders: counts[2],
    completedOrders: counts[3],
  };
}

async function recentOrders(col, filterBy, limit = 5) {
  const items = await col
    .find(filterBy, { sort: { createdAt: -1 }, limit })
    .toArray();
  return items.map(toClientOrder);
}

router.get(
  "/user",
  requireAuth,
  requireRoles("user"),
  asyncHandler(async (req, res) => {
    const db = await getDb();
    const orders = db.collection(COLLECTIONS.orders);
    const byCustomer = { customerId: req.userId };
    const [counts, recent] = await Promise.all([
      orderCounts(orders, byCustomer),
      recentOrders(orders, byCustomer),
    ]);
    res.json({ ...counts, recentOrders: recent });
  })
);

router.get(
  "/vendor",
  requireAuth,
  requireRoles("vendor"),
  asyncHandler(async (req, res) => {
    const db = await getDb();
    const products = db.collection(COLLECTIONS.products);
    const orders = db.collection(COLLECTIONS.orders);
    const byVendor = { vendorId: req.userId };
    const [productCounts, counts, recent] = await Promise.all([
      Promise.all([
        products.countDocuments(byVendor),
        products.countDocuments({ ...byVendor, status: "approved" }),
        products.countDocuments({ ...byVendor, status: "pending" }),
        products.countDocuments({ ...byVendor, status: "rejected" }),
      ]),
      orderCounts(orders, byVendor),
      recentOrders(orders, byVendor),
    ]);
    res.json({
      totalProducts: productCounts[0],
      approvedProducts: productCounts[1],
      pendingProducts: productCounts[2],
      rejectedProducts: productCounts[3],
      premium: req.currentUser.premium,
      ...counts,
      recentOrders: recent,
    });
  })
);

router.get(
  "/admin",
  requireAuth,
  requireRoles("admin"),
  asyncHandler(async (req, res) => {
    const db = await getDb();
    const users = db.collection(COLLECTIONS.users);
    const products = db.collection(COLLECTIONS.products);
    const orders = db.collection(COLLECTIONS.orders);
    const [counts, recentPayments] = await Promise.all([
      Promise.all([
        users.countDocuments({}),
        users.countDocuments({ role: "vendor" }),
        users.countDocuments({ role: "user" }),
        users.countDocuments({ role: "vendor", premium: true }),
        products.countDocuments({}),
        products.countDocuments({ status: "pending" }),
        orders.countDocuments({}),
        orders.countDocuments({ status: "pending" }),
        orders.countDocuments({ status: "completed" }),
      ]),
      db.collection(COLLECTIONS.payments).find({}, { sort: { createdAt: -1 }, limit: 5 }).toArray(),
    ]);
    res.json({
      totalUsers: counts[0],
      totalVendors: counts[1],
      totalCustomers: counts[2],
      totalPremiumVendors: counts[3],
      totalProducts: counts[4],
      pendingProducts: counts[5],
      totalOrders: counts[6],
      pendingOrders: counts[7],
      completedOrders: counts[8],
      recentPayments: recentPayments.map((p) => ({ ...p, _id: String(p._id) })),
    });
  })
);

export default router;
