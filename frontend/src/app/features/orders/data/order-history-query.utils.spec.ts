import { convertToParamMap } from '@angular/router';
import {
  buildOrderHistoryQueryParams,
  parseOrderHistoryQuery,
} from './order-history-query.utils';

describe('order-history-query.utils', () => {
  it('defaults omitted parameters to page=0 and size=10 without normalization', () => {
    const parsed = parseOrderHistoryQuery(convertToParamMap({}));
    expect(parsed.query).toEqual({ page: 0, size: 10 });
    expect(parsed.needsNormalization).toBe(false);
  });

  it('preserves valid zero-based page and supported sizes cleanly', () => {
    const parsed = parseOrderHistoryQuery(convertToParamMap({ page: '2', size: '20' }));
    expect(parsed.query).toEqual({ page: 2, size: 20 });
    expect(parsed.needsNormalization).toBe(false);
    expect(buildOrderHistoryQueryParams(parsed.query)).toEqual({ page: 2, size: 20 });
  });

  it('normalizes negative, non-numeric, padded, unsafe integers, and unsupported page sizes', () => {
    expect(parseOrderHistoryQuery(convertToParamMap({ page: '-3', size: '10' }))).toEqual({
      query: { page: 0, size: 10 },
      needsNormalization: true,
    });
    expect(parseOrderHistoryQuery(convertToParamMap({ page: 'abc', size: '999' }))).toEqual({
      query: { page: 0, size: 10 },
      needsNormalization: true,
    });
    expect(parseOrderHistoryQuery(convertToParamMap({ page: '01', size: '5' }))).toEqual({
      query: { page: 0, size: 5 },
      needsNormalization: true,
    });
    expect(
      parseOrderHistoryQuery(convertToParamMap({ page: '9007199254740992', size: '15' })),
    ).toEqual({
      query: { page: 0, size: 10 },
      needsNormalization: true,
    });
  });
});
