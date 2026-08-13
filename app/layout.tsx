import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Peach 🍑 - 像画 PPT 一样画 HTML",
  description: "面向已有 HTML 的 AI 原生可视化编辑器。模型负责看懂，Layout 系统负责不把页面改坏。",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="h-full antialiased">
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}
