import type { Metadata } from "next";
import "./globals.css";
export const metadata: Metadata = {
  title: "Follower Gainer | Stateless publishing",
  description: "An Azure-native, database-free social publishing experiment."
};
export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en" data-theme="business"><body className="min-h-screen bg-base-300 text-base-content">{children}</body></html>;
}
