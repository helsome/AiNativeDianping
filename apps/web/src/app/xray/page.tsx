import type { Metadata } from 'next';
import { XrayWorkbench } from '../../components/xray/workbench';
import { Workspace } from '../../components/xray/workspace';

export const metadata: Metadata = {
  title: '运行透视 · 附近',
};

export default function XrayPage() {
  return (
    <Workspace
      active="xray"
      title="每一次执行，都有据可查"
      description="按运行编号查看真实路由、工具事件和成本记录。数据仅限当前登录账号。"
    >
      <XrayWorkbench />
    </Workspace>
  );
}
