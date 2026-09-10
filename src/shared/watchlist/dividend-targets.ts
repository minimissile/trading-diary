export const dividendTargetYields = Array.from({ length: 11 }, (_, index) => 5 + index * 0.5);

export function dividendTargetPrice(dividendPerShare: number | null | undefined, yieldPercent: number): number | null {
  if (
    dividendPerShare == null ||
    !Number.isFinite(dividendPerShare) ||
    dividendPerShare <= 0 ||
    !Number.isFinite(yieldPercent) ||
    yieldPercent <= 0
  )
    return null;
  return (dividendPerShare * 100) / yieldPercent;
}
