import type { NextConfig } from "next";

const isStaticExport = process.env.STATIC_EXPORT === "1";

const nextConfig: NextConfig = isStaticExport
  ? {
      output: "export",
      basePath: "/peach",
      images: { unoptimized: true },
    }
  : {
      /* default full Next.js config */
    };

export default nextConfig;
