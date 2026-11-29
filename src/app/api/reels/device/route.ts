import { listReelManifest } from "@/db/reels";
import { hasAccess } from "@/lib/access";

/**
 * Every reel on the server with its version (16.2): what the device compares
 * its own copy of the reels to. Read only.
 */
export async function GET() {
  if (!(await hasAccess())) {
    return Response.json({ error: "Access code required." }, { status: 401 });
  }
  const reels = await listReelManifest();
  return Response.json({ reels }, { headers: { "Cache-Control": "private, no-store" } });
}
