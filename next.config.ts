import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  images: {
    unoptimized: true,
  },
  // Исключаем нативный модуль bcrypt из бандлинга Webpack на сервере
  serverExternalPackages: ["bcrypt"],
};

export default nextConfig;
