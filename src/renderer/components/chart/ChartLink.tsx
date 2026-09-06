import type { ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { createChartSession, type ChartStock } from '../../lib/chart/chart-session';
import { buildChartWorkspacePath, buildPositionChartPath } from '../../router/paths';

export function ChartLink({
  symbol,
  items,
  title,
  children,
  className,
}: {
  symbol: string;
  items: readonly ChartStock[];
  title: string;
  children: ReactNode;
  className?: string;
}): React.JSX.Element {
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <Link
      className={className}
      to={buildPositionChartPath(symbol)}
      onClick={(event) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        const session = createChartSession({
          title,
          items,
          selectedSymbol: symbol,
          returnTo: `${location.pathname}${location.search}`,
        });
        if (session) void navigate(buildChartWorkspacePath(session.id, session.selectedSymbol));
      }}
    >
      {children}
    </Link>
  );
}
