function canvasToJpeg(canvas, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => {
      if (blob) resolve(blob);
      else reject(new Error("The browser could not encode this image."));
    }, "image/jpeg", quality);
  });
}

export async function compressImageToJpeg(file, {
  maxDimension = 1600,
  initialQuality = 0.88,
  targetBytes = 180 * 1024,
  maxBytes = 450 * 1024
} = {}) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error(`Could not decode ${file.name} for safe image compression. Try exporting it as JPG or PNG.`);
  }

  let scale = Math.min(1, maxDimension / Math.max(bitmap.width, bitmap.height));
  let quality = initialQuality;
  let smallestBlob = null;
  try {
    for (let attempt = 0; attempt < 18; attempt += 1) {
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext("2d");
      if (!context) throw new Error("The browser could not prepare an image canvas.");
      context.fillStyle = "#fff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await canvasToJpeg(canvas, quality);
      if (blob.size <= targetBytes) return blob;
      if (blob.size <= maxBytes && (!smallestBlob || blob.size < smallestBlob.size)) {
        smallestBlob = blob;
      }

      if (quality > 0.62) {
        quality = Math.max(0.62, quality - 0.08);
      } else {
        scale *= 0.82;
        quality = initialQuality;
      }
      if (Math.max(canvas.width, canvas.height) < 480) break;
    }
  } finally {
    bitmap.close?.();
  }

  if (smallestBlob) return smallestBlob;
  throw new Error(`${file.name} could not be compressed below ${Math.floor(maxBytes / 1024)} KiB while preserving usable image dimensions. Choose a smaller image or crop.`);
}
