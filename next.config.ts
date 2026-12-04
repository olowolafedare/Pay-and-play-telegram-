import type { NextConfig } from "next";
import { initOpenNextCloudflareForDev } from "@opennextjs/cloudflare";

const nextConfig: NextConfig = { poweredByHeader: false };
export default nextConfig;

// Lets `npm run dev` see Cloudflare bindings (e.g. Hyperdrive) locally.
initOpenNextCloudflareForDev();
