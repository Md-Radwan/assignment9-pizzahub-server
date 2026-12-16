import { Router } from "express";
import Stripe from "stripe";
import { COLLECTIONS, getDb } from "../db.js";
import { buildUserIdQuery, requireAuth, requireRoles } from "../middleware.js";
import { ApiError, asyncHandler, paginatedResponse, parsePagination } from "../lib/utils.js";

const router = Router();

let stripeClient = null;
function getStripe() {
  if (!process.env.STRIPE_SECRET_KEY) {
    throw new ApiError(500, "STRIPE_NOT_CONFIGURED", "Stripe is not configured on the server.");
  }
  if (!stripeClient) stripeClient = new Stripe(process.env.STRIPE_SECRET_KEY);
  return stripeClient;
}

function getPriceId() {
  const priceId = process.env.STRIPE_PRICE_ID;
  if (!priceId) {
    throw new ApiError(500, "STRIPE_PRICE_NOT_CONFIGURED", "STRIPE_PRICE_ID is not set on the server.");
  }
  return priceId;
}

// ---------- Create Checkout Session (vendor premium, one-time) ----------
router.post(
  "/checkout-session",
  requireAuth,
  requireRoles("vendor"),
  asyncHandler(async (req, res) => {
    if (req.currentUser.premium) {
      throw new ApiError(409, "ALREADY_PREMIUM", "Premium is already active for this account.");
    }
    const stripe = getStripe();
    const priceId = getPriceId();
    const clientUrl = process.env.CLIENT_URL || "http://localhost:3000";

    let session;
    try {
      session = await stripe.checkout.sessions.create({
        mode: "payment",
        line_items: [{ price: priceId, quantity: 1 }],
        // Email comes from the authenticated session — never from the client.
        customer_email: req.currentUser.email,
        payment_intent_data: {
          receipt_email: req.currentUser.email,
        },
        metadata: {
          purpose: "vendor_premium",
          userId: req.userId,
          email: req.currentUser.email,
        },
        client_reference_id: req.userId,
        integration_identifier: "ph0011",
        success_url: `${clientUrl}/payment/success?session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${clientUrl}/payment/cancel`,
      });
    } catch (err) {
      console.error("[stripe] checkout session creation failed:", err.message);
      throw new ApiError(502, "STRIPE_ERROR", "Could not start Stripe Checkout. Please try again.");
    }
    res.json({ url: session.url, sessionId: session.id });
  })
);

// ---------- Verify payment (NO webhook) ----------
// The frontend redirects here after Checkout with the session id. The server
// independently retrieves the session from Stripe and activates Premium only
// when every check passes. Safe to call repeatedly (idempotent).
router.post(
  "/verify-payment",
  requireAuth,
  asyncHandler(async (req, res) => {
    const sessionId = req.body?.sessionId || req.body?.session_id;
    if (typeof sessionId !== "string" || !sessionId.startsWith("cs_")) {
      throw new ApiError(400, "VALIDATION_ERROR", "A valid Stripe Checkout session id is required.");
    }
    const stripe = getStripe();
    const expectedPriceId = getPriceId();

    let session;
    try {
      session = await stripe.checkout.sessions.retrieve(sessionId, {
        expand: ["line_items"],
      });
    } catch {
      throw new ApiError(400, "INVALID_SESSION", "Checkout session not found in Stripe.");
    }

    // Ownership + purpose: the session must belong to the signed-in user.
    if (session.metadata?.userId !== req.userId || session.metadata?.purpose !== "vendor_premium") {
      throw new ApiError(403, "PAYMENT_USER_MISMATCH", "This payment does not belong to your account.");
    }
    if (session.mode !== "payment") {
      throw new ApiError(400, "PAYMENT_NOT_PAID", "Checkout session is not a payment session.");
    }
    if (session.payment_status !== "paid") {
      throw new ApiError(400, "PAYMENT_NOT_PAID", "Payment has not completed in Stripe.");
    }

    const lineItems = session.line_items?.data || [];
    const item = lineItems[0];
    if (
      lineItems.length !== 1 ||
      !item ||
      item.price?.id !== expectedPriceId ||
      item.quantity !== 1 ||
      item.amount_total !== session.amount_total ||
      !(session.amount_total > 0)
    ) {
      throw new ApiError(400, "PAYMENT_MISMATCH", "Payment details do not match the Premium product.");
    }

    const db = await getDb();
    const usersCol = db.collection(COLLECTIONS.users);
    const paymentsCol = db.collection(COLLECTIONS.payments);
    const user = await usersCol.findOne(buildUserIdQuery(req.userId));
    if (!user) throw new ApiError(404, "NOT_FOUND", "User account not found.");

    // Already premium through a different payment: do not create a second
    // activation or a duplicate inconsistent record.
    if (user.premium === true && user.stripeCheckoutSessionId !== session.id) {
      return res.json({ success: true, alreadyPremium: true, premium: true });
    }

    const now = new Date();
    const existing = await paymentsCol.findOne({ checkoutSessionId: session.id });
    if (!existing) {
      const record = {
        userId: req.userId,
        userEmail: req.currentUser.email,
        userName: req.currentUser.name,
        checkoutSessionId: session.id,
        paymentIntentId: typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id || null,
        priceId: expectedPriceId,
        amount: Math.round(session.amount_total) / 100,
        currency: session.currency,
        status: "paid",
        createdAt: session.created ? new Date(session.created * 1000) : now,
        verifiedAt: now,
      };
      try {
        await paymentsCol.insertOne(record);
      } catch (err) {
        // Concurrent duplicate verification: unique index on checkoutSessionId
        // means another request already recorded this exact payment.
        if (err?.code !== 11000) throw err;
      }
    }

    if (user.premium !== true) {
      await usersCol.updateOne(buildUserIdQuery(req.userId), {
        $set: {
          premium: true,
          premiumActivatedAt: now,
          stripeCheckoutSessionId: session.id,
          stripePaymentIntentId:
            typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id || null,
          stripePriceId: expectedPriceId,
        },
      });
    }

    const payment = await paymentsCol.findOne({ checkoutSessionId: session.id });
    res.json({
      success: true,
      premium: true,
      alreadyPremium: existing !== null,
      payment: payment
        ? { ...payment, _id: String(payment._id) }
        : null,
    });
  })
);

// ---------- Current premium/payment status ----------
router.get(
  "/payment-status",
  requireAuth,
  asyncHandler(async (req, res) => {
    const db = await getDb();
    const payment = await db
      .collection(COLLECTIONS.payments)
      .find({ userId: req.userId })
      .sort({ createdAt: -1 })
      .limit(1)
      .next();
    res.json({
      premium: req.currentUser.premium,
      payment: payment ? { ...payment, _id: String(payment._id) } : null,
    });
  })
);

// ---------- My premium payment history ----------
router.get(
  "/records/mine",
  requireAuth,
  asyncHandler(async (req, res) => {
    const db = await getDb();
    const { page, limit, skip } = parsePagination(req.query);
    const col = db.collection(COLLECTIONS.payments);
    const filter = { userId: req.userId };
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
