import { ObjectId } from "mongodb";

export class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function sendError(res, err) {
  if (err instanceof ApiError) {
    return res.status(err.status).json({ error: err.code, message: err.message });
  }
  console.error("[api]", err);
  return res.status(500).json({
    error: "INTERNAL_ERROR",
    message: "Something went wrong on the server.",
  });
}

export const asyncHandler =
  (fn) =>
  (req, res, next) =>
    Promise.resolve(fn(req, res, next)).catch(next);

export function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function parsePagination(query, { defaultLimit = 20, maxLimit = 50 } = {}) {
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(maxLimit, Math.max(1, parseInt(query.limit, 10) || defaultLimit));
  return { page, limit, skip: (page - 1) * limit };
}

export function paginatedResponse(res, { items, total, page, limit }) {
  return res.json({
    data: items,
    pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
  });
}

export function toObjectId(id, label = "Resource") {
  if (!ObjectId.isValid(id)) {
    throw new ApiError(400, "INVALID_ID", `${label} id is invalid.`);
  }
  return new ObjectId(id);
}

export function requireString(value, field, { min = 1, max = 500 } = {}) {
  if (typeof value !== "string" || value.trim().length < min || value.trim().length > max) {
    throw new ApiError(400, "VALIDATION_ERROR", `${field} must be between ${min} and ${max} characters.`);
  }
  return value.trim();
}

export function optionalString(value, { max = 2000 } = {}) {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || value.length > max) {
    throw new ApiError(400, "VALIDATION_ERROR", "Invalid string value.");
  }
  return value.trim();
}

export function toClientProduct(doc) {
  if (!doc) return null;
  return { ...doc, _id: String(doc._id), vendorId: doc.vendorId ? String(doc.vendorId) : doc.vendorId };
}

export function toClientOrder(doc) {
  if (!doc) return null;
  return { ...doc, _id: String(doc._id) };
}

export const PRODUCT_CATEGORIES = ["Chotpoti", "Fuska"];
export const PRODUCT_STATUSES = ["pending", "approved", "rejected"];
export const ORDER_STATUSES = ["pending", "accepted", "cancelled", "completed"];
