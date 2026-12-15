import type { Metadata } from "next";
import CandleDashboard from "@/components/CandleDashboard";

export const metadata: Metadata = { title: "DTS: Bitcoin", description: "Bitcoin candles." };

export default function BtcPage() {
  return <CandleDashboard pair="BTC_USD" market="btc" symbol="BTCUSD" digits={0} />;
}
