import { defineCloudflareConfig } from "@opennextjs/cloudflare";

// The game has no cached/ISR pages (everything is live API calls), so the default config is enough.
export default defineCloudflareConfig({});
