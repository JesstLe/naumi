import "server-only";
import sharp from "sharp";

export class ExpandInputError extends Error {}

/** Bound geometry before any billing or supplier request. Never create zero-size images. */
export function expansionGeometry(width: number, height: number, ratioW: number, ratioH: number, max = 4096) {
  if (![width, height, ratioW, ratioH].every(value => Number.isFinite(value) && value > 0)) throw new ExpandInputError("图片尺寸或目标比例无效");
  const ratio = ratioW / ratioH;
  if (!Number.isFinite(ratio) || ratio <= 0) throw new ExpandInputError("目标比例无效");
  if (Math.abs(width / height - ratio) / ratio < 0.02) throw new ExpandInputError("当前图片已是该比例，无需扩图");
  const outerWidth = Math.max(width, height * ratio), outerHeight = Math.max(height, width / ratio);
  const scale = Math.min(1, max / Math.max(outerWidth, outerHeight));
  const targetW = Math.round(outerWidth * scale), targetH = Math.round(outerHeight * scale);
  const sourceW = Math.max(1, Math.min(targetW, Math.round(width * scale))), sourceH = Math.max(1, Math.min(targetH, Math.round(height * scale)));
  if (![targetW, targetH, sourceW, sourceH].every(Number.isSafeInteger) || Math.min(targetW, targetH) < 64) throw new ExpandInputError("目标画幅过窄，请选择其他比例");
  return { targetW, targetH, sourceW, sourceH };
}

/** Normalize the model's expanded output to the target frame and reject transparent
 * or incomplete pixels. Never hard-paste the original rectangle over the model
 * output: modern multimodal outpainting models naturally adjust framing/lighting
 * by a few pixels (or recenter), so byte-for-byte pasting creates hard seams or
 * duplicated subjects. */
export async function composeExpandedImage(edited: Buffer, original: Buffer, width: number, height: number, x: number, y: number) {
  const source = await sharp(original).metadata();
  const sourceW = source.width || 0;
  const sourceH = source.height || 0;
  if (!sourceW || !sourceH || x < 0 || y < 0 || x + sourceW > width || y + sourceH > height) {
    throw new Error("EXPAND_SOURCE_BOUNDS");
  }
  const background = await sharp(edited).rotate().resize(width, height, { fit: "fill", kernel: "lanczos3" }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  for (let i = 3; i < background.data.length; i += 4) {
    if (background.data[i] !== 255) throw new Error("EXPAND_OUTPUT_INCOMPLETE");
  }
  return sharp(background.data, { raw: background.info }).png().toBuffer();
}
