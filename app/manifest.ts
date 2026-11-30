import type { MetadataRoute } from "next";

/** The web app manifest: what makes the site installable on a phone's home screen, where it opens without the browser's bars. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "DTS — Gold Signals",
    short_name: "DTS",
    description: "Gold trade signals with an alarm when a trade opens",
    start_url: "/",
    scope: "/",
    display: "standalone",
    orientation: "portrait",
    background_color: "#0a0a0a",
    theme_color: "#0a0a0a",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
