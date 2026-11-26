import type { Metadata } from 'next';
import { MerchantWorkbench } from '../../components/merchant/workbench';
import { Workspace } from '../../components/xray/workspace';

export const metadata: Metadata = {
  title: '商家工作台 · 附近',
};

export default function MerchantPage() {
  return (
    <Workspace
      active="merchant"
      title="把经营判断，建立在证据上"
      description="核对口碑与竞品证据，由四角色提出活动方案，独立风控通过后再由你确认发布。"
    >
      <MerchantWorkbench />
    </Workspace>
  );
}
