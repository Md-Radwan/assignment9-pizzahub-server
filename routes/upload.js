import { Router } from "express";
import multer from "multer";
import { ApiError, asyncHandler } from "../lib/utils.js";

const router = Router();

const MAX_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB
const ALLOWED_MIME_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"];

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_SIZE_BYTES },
  fileFilter: (_req, file, cb) => {
    if (ALLOWED_MIME_TYPES.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new ApiError(400, "INVALID_FILE_TYPE", "Only JPG, PNG, WEBP or GIF images are allowed."));
    }
  },
});

// POST /api/upload/image  (multipart/form-data, field: "image")
// Proxies the upload to ImgBB with the server-side API key. The key never
// reaches the browser. Used for signup profile images (pre-account, hence no
// auth requirement) and for vendor product images.
router.post(
  "/image",
  (req, res, next) => {
    upload.single("image")(req, res, (err) => {
      if (!err) return next();
      if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE") {
        return next(new ApiError(400, "FILE_TOO_LARGE", "Image must be 5 MB or smaller."));
      }
      next(err);
    });
  },
  asyncHandler(async (req, res) => {
    if (!req.file) {
      throw new ApiError(400, "VALIDATION_ERROR", "No image file was provided.");
    }
    const apiKey = process.env.IMGBB_API_KEY;
    if (!apiKey) {
      throw new ApiError(503, "IMGBB_NOT_CONFIGURED", "Image hosting is not configured on the server yet.");
    }

    const form = new FormData();
    form.append(
      "image",
      new Blob([req.file.buffer], { type: req.file.mimetype }),
      req.file.originalname || "image"
    );

    let result;
    try {
      const upstream = await fetch(
        `https://api.imgbb.com/1/upload?key=${encodeURIComponent(apiKey)}`,
        { method: "POST", body: form }
      );
      result = await upstream.json();
    } catch {
      throw new ApiError(502, "IMGBB_UNREACHABLE", "Image hosting service is unreachable. Please try again.");
    }

    if (!result?.success || !result?.data?.url) {
      const message = result?.error?.message || "ImgBB rejected the upload.";
      throw new ApiError(502, "IMGBB_UPLOAD_FAILED", message);
    }

    res.json({
      url: result.data.url,
      displayUrl: result.data.display_url || result.data.url,
      thumbUrl: result.data.thumb?.url || null,
    });
  })
);

export default router;
