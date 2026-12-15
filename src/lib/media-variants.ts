import 'server-only';
import sharp from 'sharp';
import {ORIGINAL_IMAGE_MAX_PIXELS} from './image-upload-policy';

export async function makeMediaVariants(bytes: Buffer) {
  const opts = { limitInputPixels: ORIGINAL_IMAGE_MAX_PIXELS, failOn: 'error' as const };
  const meta = await sharp(bytes, opts).metadata();
  if (!meta.width || !meta.height) throw new Error('Invalid image dimensions');
  const swapped = (meta.orientation ?? 1) >= 5 && (meta.orientation ?? 1) <= 8;
  const width = swapped ? meta.height : meta.width;
  const height = swapped ? meta.width : meta.height;
  // Avoid materializing a full-resolution raw RGBA buffer (up to 256MB at 64MP).
  // Decoding directly into bounded resize pipelines lets libvips shrink-on-load
  // while failOn:'error' still validates the full compressed raster.
  const [thumbnail, preview] = await Promise.all([
    sharp(bytes, opts).rotate().resize({width:512,height:512,fit:'inside',withoutEnlargement:true}).webp({quality:76}).toBuffer(),
    sharp(bytes, opts).rotate().resize({width:1600,height:1600,fit:'inside',withoutEnlargement:true}).webp({quality:84}).toBuffer(),
  ]);
  return {width,height,thumbnail,preview};
}
