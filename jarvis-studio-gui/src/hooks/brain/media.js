/* Files the user attaches (chat paperclip, home bar +), turned into what the brain is
 * sent: a downscaled JPEG data URL for a photo, bare base64 for a PDF. */

/** A phone photo is 3–12 MB and the model gets it on every tool round of the turn: send a
 *  JPEG no longer than 1536 px a side (Gemini scales larger ones down anyway). */
export async function shrinkToJpeg(file, maxSide = 1536) {
  const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
  const scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  canvas.getContext("2d").drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close();
  return canvas.toDataURL("image/jpeg", 0.85);
}

/** A file's bytes as base64, without the data-URL prefix. */
export function fileBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      resolve(String(reader.result).slice(String(reader.result).indexOf(",") + 1));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}
