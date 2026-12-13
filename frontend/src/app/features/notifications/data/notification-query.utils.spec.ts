import { buildNotificationQueryParams, parseNotificationPageQuery } from './notification-query.utils';

describe('notification-query.utils', () => {
  it('normalizes invalid pagination params, unsupported notification types, and unreadOnly flags safely', () => {
    const normalized = parseNotificationPageQuery({
      page: '-3',
      size: '999',
      type: 'INVALID_FILTER',
      unreadOnly: 'maybe',
    });
    expect(normalized).toEqual({
      page: 0,
      size: 20,
      type: null,
      unreadOnly: false,
    });

    const filtered = parseNotificationPageQuery({
      page: '2',
      size: '10',
      type: 'payment_refunded',
      unreadOnly: 'true',
    });
    expect(filtered).toEqual({
      page: 2,
      size: 10,
      type: 'PAYMENT_REFUNDED',
      unreadOnly: true,
    });

    expect(buildNotificationQueryParams(filtered)).toEqual({
      page: 2,
      size: 10,
      type: 'PAYMENT_REFUNDED',
      unreadOnly: 'true',
    });
    expect(buildNotificationQueryParams(normalized)).toEqual({
      page: 0,
      size: 20,
    });
  });
});
