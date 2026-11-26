import type { NextConfig } from 'next';

const config: NextConfig = {
  transpilePackages: ['@dianping/contracts'],
  poweredByHeader: false,
  webpack(config) {
    config.resolve.extensionAlias = {
      '.js': ['.ts', '.tsx', '.js'],
      '.mjs': ['.mts', '.mjs'],
    };
    return config;
  },
};
export default config;
