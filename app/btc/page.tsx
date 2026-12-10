import type { Metadata } from "next";
import BtcDashboard from "@/components/BtcDashboard";

export const metadata: Metadata = {
  title: "DTS: Bitcoin",
  description: "AI chart analysis for Bitcoin. You decide.",
};

export default function BtcPage() {
  return <BtcDashboard />;
}
