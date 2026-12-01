// The period switcher, mapped onto each service's own range names.
// Last.fm periods are rolling windows; ListenBrainz ranges are mostly
// calendar-aligned (last week, last month...), so the labels stay loose.

export type Period = '7day' | '1month' | '3month' | '6month' | '12month' | 'overall';
export const PERIODS: Period[] = ['7day', '1month', '3month', '6month', '12month', 'overall'];

export type LbRange = 'week' | 'month' | 'quarter' | 'half_yearly' | 'year' | 'all_time';

const LB_RANGE: Record<Period, LbRange> = {
  '7day': 'week',
  '1month': 'month',
  '3month': 'quarter',
  '6month': 'half_yearly',
  '12month': 'year',
  overall: 'all_time',
};

export const PERIOD_COPY: Record<Period, { tab: string; crumb: string }> = {
  '7day': { tab: '7 days', crumb: 'Last seven days' },
  '1month': { tab: '1 month', crumb: 'Last month' },
  '3month': { tab: '3 months', crumb: 'Last three months' },
  '6month': { tab: '6 months', crumb: 'Last six months' },
  '12month': { tab: '12 months', crumb: 'Last twelve months' },
  overall: { tab: 'All time', crumb: 'All time' },
};

/** Last.fm's `period` parameter is the Period id itself. */
export const lastfmPeriod = (p: Period): string => p;
export const lbRange = (p: Period): LbRange => LB_RANGE[p];

export function isPeriod(x: unknown): x is Period {
  return typeof x === 'string' && (PERIODS as string[]).includes(x);
}
