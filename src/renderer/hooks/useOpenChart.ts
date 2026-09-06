import { useCallback } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { createChartSession, type ChartStock } from '../lib/chart/chart-session';
import { buildChartWorkspacePath } from '../router/paths';

/** Source pages register an ordered snapshot; the shared chart owns the browsing experience. */
export function useOpenChart() {
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  return useCallback(
    (items: readonly ChartStock[], title: string, selectedSymbol = items[0]?.symbol): void => {
      if (!selectedSymbol || !items.some((item) => item.symbol === selectedSymbol)) return;
      const session = createChartSession({ items, title, selectedSymbol, returnTo: `${pathname}${search}` });
      if (session) void navigate(buildChartWorkspacePath(session.id, session.selectedSymbol));
    },
    [navigate, pathname, search],
  );
}
