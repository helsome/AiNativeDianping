import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { WebProviders } from '../components/xray/providers';
import './globals.css';

export const metadata: Metadata = {
  title: '附近 · AI 本地生活助手',
  description: '附近好店发现、随行 AI 排雷算券、商家四角色诊断与运行透视台',
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
};

const themeInitScript =
  "(function(){try{var t=localStorage.getItem('dp_theme');var d=t==='dark'||(!t&&window.matchMedia('(prefers-color-scheme: dark)').matches);if(d)document.documentElement.classList.add('dark');}catch(e){}})();";

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="zh-CN" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
      </head>
      <body>
        <WebProviders>{children}</WebProviders>
      </body>
    </html>
  );
}
