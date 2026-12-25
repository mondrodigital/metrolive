import type { Metadata, Viewport } from "next";
import "@fontsource-variable/overpass/wght.css";
import "./globals.css";
import "./panel.css";

export const metadata: Metadata = {
  title: "Bestlane — Live 3D Transit, Traffic & Express Lanes",
  description:
    "Live 3D transit, traffic, and Express Lanes toll map for Washington DC, Northern Virginia, and Maryland.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  viewportFit: "cover",
  themeColor: "#1f2329",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <head>
        <meta property="og:title" content="Bestlane" />
        <meta
          property="og:description"
          content="Live 3D transit, traffic, and Express Lanes toll map for Washington DC, Northern Virginia, and Maryland."
        />
        <meta property="og:image" content="/og.jpg" />
        <meta property="og:image:type" content="image/jpeg" />
        <meta property="og:image:width" content="1200" />
        <meta property="og:image:height" content="630" />
        <meta name="twitter:card" content="summary_large_image" />
        <meta name="twitter:title" content="Bestlane" />
        <meta
          name="twitter:description"
          content="Live 3D transit, traffic, and Express Lanes toll map for Washington DC, Northern Virginia, and Maryland."
        />
      </head>
      <body>{children}</body>
    </html>
  );
}
