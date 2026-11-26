import type { Metadata } from 'next';
import { ConsumerCanvas } from '../../components/consumer/canvas';

export const metadata: Metadata = {
  title: '附近 · 发现好店与随行 AI',
};

export default function ConsumerPage() {
  return <ConsumerCanvas />;
}
