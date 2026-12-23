import type { Metadata } from "next";
export const metadata: Metadata = {
  title: "Sukhna Purchase Invoice",
  description: "Purchase bills of Sukhna Foods",
  applicationName: "Sukhna Purchase Invoice",
  manifest: null,
  robots: { index: false, follow: false },
};
export default function Layout({ children }: { children: React.ReactNode }) { return children; }
