import { convertToParamMap } from '@angular/router';
import {
  buildPaymentHistoryQueryParams,
  parsePaymentHistoryQuery,
  parseReturnPaymentsQuery,
} from './payment-history-query.utils';

describe('payment-history-query.utils', () => {
  it('parses defaults and valid pagination parameters without normalization', () => {
    const empty = parsePaymentHistoryQuery(convertToParamMap({}));
    expect(empty.query).toEqual({ page: 0, size: 10 });
    expect(empty.needsNormalization).toBe(false);

    const valid = parsePaymentHistoryQuery(convertToParamMap({ page: '2', size: '20' }));
    expect(valid.query).toEqual({ page: 2, size: 20 });
    expect(valid.needsNormalization).toBe(false);
  });

  it('normalizes negative, non-numeric, whitespace-padded, or unsupported size parameters', () => {
    const badPage = parsePaymentHistoryQuery(convertToParamMap({ page: '-1', size: '10' }));
    expect(badPage.query).toEqual({ page: 0, size: 10 });
    expect(badPage.needsNormalization).toBe(true);

    const badSize = parsePaymentHistoryQuery(convertToParamMap({ page: '1', size: '999' }));
    expect(badSize.query).toEqual({ page: 1, size: 10 });
    expect(badSize.needsNormalization).toBe(true);

    const alpha = parsePaymentHistoryQuery(convertToParamMap({ page: 'abc', size: 'xyz' }));
    expect(alpha.query).toEqual({ page: 0, size: 10 });
    expect(alpha.needsNormalization).toBe(true);

    const padded = parsePaymentHistoryQuery(convertToParamMap({ page: ' 3 ', size: ' 50 ' }));
    expect(padded.query).toEqual({ page: 3, size: 50 });
    expect(padded.needsNormalization).toBe(true);
  });

  it('builds safe query params and validates returnPaymentsQuery navigation state', () => {
    expect(buildPaymentHistoryQueryParams({ page: -4, size: 99 as never })).toEqual({
      page: 0,
      size: 10,
    });
    expect(parseReturnPaymentsQuery({ returnPaymentsQuery: { page: 2, size: 20 } })).toEqual({
      page: 2,
      size: 20,
    });
    expect(parseReturnPaymentsQuery({ returnPaymentsQuery: { page: -1, size: 20 } })).toBeNull();
    expect(parseReturnPaymentsQuery({ returnPaymentsQuery: { page: 0, size: 15 } })).toBeNull();
    expect(parseReturnPaymentsQuery(null)).toBeNull();
  });
});
