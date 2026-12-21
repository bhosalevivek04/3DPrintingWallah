import React from "react";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Admin Operations Dashboard — NewtronLabs Workshop",
  description: "Workshop operations, catalogue, and order management portal for NewtronLabs.",
};

export default function AdminRootLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
