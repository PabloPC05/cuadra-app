// Small chart primitives built on react-native-svg (no chart library). Every chart needs
// an `accessibilityLabel` summarising its values: the numbers are always also in the
// legend, so colour is never the only signal.

export { BarChart } from './BarChart';
export type { BarChartProps, BarDatum } from './BarChart';

export { DonutChart } from './DonutChart';
export type { DonutChartProps, DonutSlice } from './DonutChart';

export { HBarPair } from './HBarPair';
export type { HBarPairDatum, HBarPairProps } from './HBarPair';

export { CHART_PALETTE, categoryColor, paletteColor } from './palette';

export {
  GRANULARITIES,
  bucketKey,
  bucketLongLabel,
  daysBetween,
  granularityForSpan,
  granularityLabel,
  seriesTotal,
  timeBuckets,
} from './buckets';
export type { Granularity, GranularityInfo, TimeBucket } from './buckets';
