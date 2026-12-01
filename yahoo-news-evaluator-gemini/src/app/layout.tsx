import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Yahoo!ニュース 成分表示チェッカー",
  description: "Yahoo!ニュースの記事をAIが分析し、論理性・根拠の信用度・事実と意見の割合をスコア化します。",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="ja">
      <body className="antialiased min-h-screen">{children}</body>
    </html>
  );
}
