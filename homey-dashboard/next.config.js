/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Emit a self-contained server bundle for the Docker/NAS deployment.
  output: 'standalone',
  // No next/image in the app: this turns the image endpoint (/_next/image) off, which several
  // of Next.js's security holes were in.
  images: { unoptimized: true },
};

module.exports = nextConfig;
