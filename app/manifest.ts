import type { MetadataRoute } from "next";

/** The web app manifest: what makes the site installable on a phone's home screen, where it opens without the browser's bars. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "DTS — Gold Setups",
    short_name: "DTS",
    description: "Flags potential gold setups with the read behind them — for your own analysis, not trades",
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
