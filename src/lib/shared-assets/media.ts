import "server-only";
import sharp from "sharp";
import { createHash } from "node:crypto";
import {
  privateMedia,
  storageDriver,
  writeStoredObject,
  readManagedObject,
} from "../storage";
import { SharedAssetError } from "./contracts";
export const MAX_ASSET_BYTES = 32 * 1024 * 1024;
export type AssetMedia = {
  key: string;
  previewKey: string;
  mime: string;
  sha256: string;
  previewHash: string;
  bytes: number;
  width: number;
  height: number;
  remoteReady: boolean;
  previewReady: boolean;
  previewBytes: number;
};
export const digest = (bytes: Uint8Array | string) =>
  createHash("sha256").update(bytes).digest("hex");
export async function prepareImage(bytes: Uint8Array) {
  if (!privateMedia)
    throw new SharedAssetError(
      "PRIVATE_STORAGE_REQUIRED",
      "企业素材需要私有媒体存储",
      503,
    );
  if (!bytes.byteLength || bytes.byteLength > MAX_ASSET_BYTES)
    throw new SharedAssetError("ASSET_SIZE", "图片超过32MiB", 413);
  try {
    const image = sharp(bytes, { limitInputPixels: 64000000, animated: false }),
      meta = await image.metadata();
    if (
      !["png", "jpeg", "webp", "avif"].includes(meta.format || "") ||
      !meta.width ||
      !meta.height ||
      (meta.pages && meta.pages > 1)
    )
      throw Error("format");
    const preview = await image
      .rotate()
      .resize({
        width: 640,
        height: 640,
        fit: "inside",
        withoutEnlargement: true,
      })
      .png()
      .toBuffer();
    return {
      bytes: Buffer.from(bytes),
      preview,
      width: meta.width,
      height: meta.height,
      mime: meta.format === "jpeg" ? "image/jpeg" : "image/" + meta.format,
      hash: digest(bytes),
      previewHash: digest(preview),
    };
  } catch {
    throw new SharedAssetError(
      "ASSET_IMAGE_INVALID",
      "请使用有效的PNG、JPEG、WebP或AVIF图片",
      400,
    );
  }
}
export async function stageImage(
  prepared: Awaited<ReturnType<typeof prepareImage>>,
  prefix: string,
): Promise<AssetMedia> {
  const ext = prepared.mime === "image/jpeg" ? "jpg" : prepared.mime.slice(6),
    key = `${prefix}/original.${ext}`,
    previewKey = `${prefix}/preview.png`;
  const original = await writeStoredObject(prepared.bytes, prepared.mime, key),
    preview = await writeStoredObject(
      prepared.preview,
      "image/png",
      previewKey,
    );
  return {
    key,
    previewKey,
    mime: prepared.mime,
    sha256: prepared.hash,
    previewHash: prepared.previewHash,
    bytes: prepared.bytes.length,
    width: prepared.width,
    height: prepared.height,
    remoteReady: original.remoteReady,
    previewReady: preview.remoteReady,
    previewBytes: prepared.preview.length,
  };
}
export async function readAssetBytes(media: AssetMedia, preview = false) {
  const object = await readManagedObject(
    "/media/" + (preview ? media.previewKey : media.key),
    MAX_ASSET_BYTES,
  );
  if (digest(object.bytes) !== (preview ? media.previewHash : media.sha256))
    throw new SharedAssetError(
      "ASSET_BYTES_CHANGED",
      "素材文件校验未通过",
      409,
    );
  return object.bytes;
}
export { storageDriver };
