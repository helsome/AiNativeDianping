'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useCallback, useState, type ReactNode } from 'react';
import { ThemeProvider } from '../shell/theme';
import { CommandPaletteProvider } from '../ui/command-palette';
import { ToastProvider } from '../ui/toast';

export function WebProviders({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { retry: false, staleTime: 3_000 } },
      }),
  );
  const handleNavigate = useCallback(
    (href: string) => {
      router.push(href);
    },
    [router],
  );

  return (
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <ToastProvider>
          <CommandPaletteProvider onNavigate={handleNavigate}>
            {children}
          </CommandPaletteProvider>
        </ToastProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );
}
