import "dotenv/config";
import express from "express";
import cors from "cors";
import { toNodeHandler } from "better-auth/node";
import { auth } from "./auth.js";
import { ensureIndexes } from "./db.js";
import { ApiError, sendError } from "./lib/utils.js";
import usersRouter from "./routes/users.js";
import productsRouter from "./routes/products.js";
import ordersRouter from "./routes/orders.js";
import stripeRouter from "./routes/stripe.js";
import uploadRouter from "./routes/upload.js";
import adminRouter from "./routes/admin.js";
import dashboardRouter from "./routes/dashboard.js";

const app = express();
const port = process.env.PORT || 4000;
const clientUrl = process.env.CLIENT_URL;

app.use(
  cors({
    origin: clientUrl,
    credentials: true,
  })
);

// Better Auth handler — mounted BEFORE express.json() so it can read the raw
// request body itself. All auth endpoints live at /api/auth/*.
app.all("/api/auth/*splat", toNodeHandler(auth));

app.use(express.json({ limit: "1mb" }));

app.get("/", (_req, res) => {
  res.json({ name: "PizzaHub API", status: "ok" });
});
app.get("/health", (_req, res) => res.json({ status: "ok" }));

app.use("/api/users", usersRouter);
app.use("/api/products", productsRouter);
app.use("/api/orders", ordersRouter);
app.use("/api/stripe", stripeRouter);
app.use("/api/upload", uploadRouter);
app.use("/api/admin", adminRouter);
app.use("/api/dashboard", dashboardRouter);

app.use((_req, res) => {
  res.status(404).json({ error: "NOT_FOUND", message: "Route not found." });
});

// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  if (err instanceof ApiError) return sendError(res, err);
  if (err?.name === "MulterError") {
    return res.status(400).json({ error: "UPLOAD_ERROR", message: err.message });
  }
  return sendError(res, err);
});

// Listen immediately (also required by Vercel's Node runtime, which invokes
// the exported app); index creation runs in the background and is cached.
ensureIndexes();
app.listen(port, () => {
  console.log(`PizzaHub API listening on port ${port}`);
});


export default app