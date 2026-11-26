import type { Metadata } from 'next';
import { ConsumerCanvas } from '../../components/consumer/canvas';

export const metadata: Metadata = {
  title: '附近 · 移动版',
};

export default function MobilePage() {
  return <ConsumerCanvas mobile />;
}
