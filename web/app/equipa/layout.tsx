import type { Metadata } from "next";
import type { ReactNode } from "react";

// Portal interno da equipa: fora dos motores de busca e sem link na landing pública.
export const metadata: Metadata = {
  title: "Portal da equipa — Luena Design",
  robots: { index: false, follow: false, nocache: true },
};

export default function EquipaLayout({ children }: { children: ReactNode }) {
  return <div className="staff">{children}</div>;
}
