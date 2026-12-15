import CandleDashboard from "@/components/CandleDashboard";

export default function Home() {
  return <CandleDashboard pair="XAU_USD" market="gold" symbol="XAUUSD" digits={2} />;
}
