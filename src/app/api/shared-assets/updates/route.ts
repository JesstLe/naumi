import { sharedAssetHttp } from "@/lib/shared-assets/http";
export const runtime = "nodejs";
export function GET(request: Request) {
  return sharedAssetHttp(request, "updates");
}
