import type { Metadata, Viewport } from "next";
import Link from "next/link";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import AlarmCenter from "@/components/AlarmCenter";
import Clock from "@/components/Clock";
import { EXECUTION_BAR_SECONDS, EXECUTION_TIMEFRAME } from "@/lib/analysis/execution";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "DTS — Gold Signals",
  description: "Signal-only gold trading system: a market-structure scalp on the 15-minute chart — one trade at a time, 1:3 target, closed within five hours",
  // installed on a phone's home screen it opens as an app (app/manifest.ts)
  appleWebApp: { capable: true, title: "DTS", statusBarStyle: "black-translucent" },
  icons: { apple: "/apple-touch-icon.png", icon: "/icon-192.png" },
};

export const viewport: Viewport = { themeColor: "#0a0a0a", width: "device-width", initialScale: 1, viewportFit: "cover" };

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased dark`}
    >
      <body className="flex min-h-full flex-col">
        <header className="flex flex-wrap items-center gap-x-6 gap-y-1 border-b border-neutral-800 bg-neutral-950 px-4 py-2.5">
          <span className="text-sm font-bold tracking-wide text-neutral-100">
            DTS <span className="font-normal text-neutral-500">· gold signals</span>
          </span>
          <nav className="flex gap-4 text-sm text-neutral-400">
            <Link href="/" className="hover:text-neutral-100">Gold</Link>
            <Link href="/btc" className="hover:text-neutral-100">Bitcoin</Link>
            <Link href="/backtests" className="hover:text-neutral-100">Backtests</Link>
            <Link href="/login" className="hover:text-neutral-100">Login</Link>
          </nav>
          <Clock barSeconds={EXECUTION_BAR_SECONDS} timeframe={EXECUTION_TIMEFRAME} />
          <AlarmCenter />
        </header>
        <main className="flex min-h-0 flex-1 flex-col">{children}</main>
      </body>
    </html>
  );
}
