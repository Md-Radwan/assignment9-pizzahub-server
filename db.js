import { MongoClient } from "mongodb";

// One shared MongoClient for the whole process (Better Auth adapter + all
// API routes). Created once, connected once, never closed per-request.
// This prevents MongoTopologyClosedError caused by connect/close churn
// (e.g. serverless-style per-request clients in a long-lived Express server).
const uri = process.env.MONGODB_URI;
const dbName = process.env.MONGODB_DB || "assignPizzaHub";

export const mongoClient = new MongoClient(uri, {
  maxPoolSize: 10,
  minPoolSize: 0,
  serverSelectionTimeoutMS: 10000,
});

let connectPromise = null;

export function getDb() {
  if (!connectPromise) {
    connectPromise = mongoClient.connect();
    // Allow a retry on the next call if the initial connect fails outright
    // instead of caching a permanently rejected promise.
    connectPromise.catch(() => {
      connectPromise = null;
    });
  }
  return connectPromise.then(() => mongoClient.db(dbName));
}

// Synchronous handle for the Better Auth adapter (driver queues commands
// until the connection is established).
export const authDb = mongoClient.db(dbName);

export const COLLECTIONS = {
  users: "user", // Better Auth's user collection
  products: "products",
  orders: "orders",
  payments: "payments",
};

let indexesPromise = null;

export function ensureIndexes() {
  if (!indexesPromise) {
    indexesPromise = (async () => {
      const db = await getDb();
      await Promise.all([
        db.collection(COLLECTIONS.products).createIndex({ status: 1, createdAt: -1 }),
        db.collection(COLLECTIONS.products).createIndex({ vendorId: 1, status: 1 }),
        db.collection(COLLECTIONS.orders).createIndex({ customerId: 1, createdAt: -1 }),
        db.collection(COLLECTIONS.orders).createIndex({ vendorId: 1, createdAt: -1 }),
        db.collection(COLLECTIONS.orders).createIndex({ status: 1 }),
        db.collection(COLLECTIONS.payments).createIndex(
          { checkoutSessionId: 1 },
          { unique: true }
        ),
        db.collection(COLLECTIONS.payments).createIndex({ userId: 1, createdAt: -1 }),
        db.collection(COLLECTIONS.users).createIndex({ role: 1 }),
      ]);
    })().catch((err) => {
      indexesPromise = null;
      console.error("[db] index creation failed:", err.message);
    });
  }
  return indexesPromise;
}
