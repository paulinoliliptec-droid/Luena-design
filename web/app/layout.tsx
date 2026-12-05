import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { Montserrat, Inter } from "next/font/google";
import "./globals.css";

const display = Montserrat({ subsets: ["latin"], weight: ["600", "700", "800"], variable: "--font-display" });
const body = Inter({ subsets: ["latin"], weight: ["400", "500", "600"], variable: "--font-body" });

export const metadata: Metadata = {
  metadataBase: new URL("https://luena-design.vercel.app"),
  title: "Luena Design — Camisolas, estampagem e brindes personalizados em Luanda",
  description:
    "Camisolas em sublimação total, t-shirts, uniformes e brindes personalizados. Peça o seu orçamento pelo WhatsApp. Luanda, Bairro Mártires de Kifangondo.",
  icons: { icon: "/logo-luena.svg" },
  openGraph: {
    title: "Luena Design — A qualidade próxima de si",
    description: "Camisolas, estampagem, brindes e costura por medida em Luanda. Orçamento rápido pelo WhatsApp.",
    images: ["/logo-luena.svg"],
    locale: "pt_AO",
    type: "website",
  },
};

export const viewport: Viewport = { themeColor: "#2e3191" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="pt" className={`${display.variable} ${body.variable}`}>
      <body>{children}</body>
    </html>
  );
}
