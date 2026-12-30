import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Peach 🍑 - HTML 可视化编辑与 PPTX 一键导出",
  description: "面向已有 HTML 的可视化编辑器：点击直接改字换图、删改模块不崩版，一键导出干净 HTML 或可编辑 PPTX 幻灯片。",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN" className="h-full antialiased">
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}
