import { Inspector } from '@/components/Inspector';
import { LogPanel } from '@/components/LogPanel';

export function RightPanel() {
  return (
    <aside className="flex h-full w-[326px] shrink-0 flex-col border-l border-white/[0.07] bg-[#080e1b]/75 lg:w-[344px] xl:w-[366px]">
      <div className="min-h-0 flex-1">
        <Inspector />
      </div>
      <div className="h-[43%] min-h-[236px] shrink-0 border-t border-white/[0.09]">
        <LogPanel />
      </div>
    </aside>
  );
}
