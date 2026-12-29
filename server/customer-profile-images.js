import { createHash } from "node:crypto";

export function detectCustomerProfileImageType(buffer, declaredType) {
  if (!Buffer.isBuffer(buffer)) return null;
  const signatures = {
    "image/jpeg": buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff,
    "image/png": buffer.length >= 8
      && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
    "image/webp": buffer.length >= 12
      && buffer.toString("ascii", 0, 4) === "RIFF"
      && buffer.toString("ascii", 8, 12) === "WEBP"
  };
  return signatures[declaredType] ? declaredType : null;
}

export function customerProfileImageFileName(userId, type) {
  const digest = createHash("sha256").update(userId).digest("hex");
  const extension = type === "image/png" ? "png" : type === "image/webp" ? "webp" : "jpg";
  return `${digest}.${extension}`;
}
