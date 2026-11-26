import type { Metadata } from 'next';
import { ConsumerNote } from '../../../../components/consumer/note';

export const metadata: Metadata = {
  title: '探店笔记 · 附近',
};

export default async function NotePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  return <ConsumerNote id={(await params).id} />;
}
