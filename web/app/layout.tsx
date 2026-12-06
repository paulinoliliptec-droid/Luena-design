import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import localFont from "next/font/local";
import "./globals.css";

// Fontes alojadas no projecto (variáveis, subconjunto latino): o build não depende do Google Fonts,
// que falhou duas vezes a 6/12 («Cannot read properties of null») e fez cair um deploy.
const display = localFont({ src: "./fonts/Montserrat-latin.woff2", weight: "600 800", variable: "--font-display", display: "swap", fallback: ["system-ui", "Arial", "sans-serif"] });
const body = localFont({ src: "./fonts/Inter-latin.woff2", weight: "400 600", variable: "--font-body", display: "swap", fallback: ["system-ui", "Arial", "sans-serif"] });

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
