import { sharedAssetHttp } from "@/lib/shared-assets/http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const POST = (r: Request) => sharedAssetHttp(r, "collection");
