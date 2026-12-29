import { parsePositiveId } from './positive-id';

describe('parsePositiveId', () => {
  it.each([
    [1, 1],
    [42, 42],
    ['31', 31],
    ['91', 91],
    ['42', 42],
    [' 7 ', 7],
    [' 42 ', 42],
    [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
    ['9007199254740991', Number.MAX_SAFE_INTEGER],
  ])('accepts %j as %i', (raw, expected) => {
    expect(parsePositiveId(raw)).toBe(expected);
  });

  it.each([
    '',
    '   ',
    '0',
    '007',
    '+1',
    '-3',
    '-4',
    '-5',
    '1.5',
    '12.5',
    '1e2',
    '0x10',
    'abc',
    '42abc',
    '12abc',
    '1 2',
    '9007199254740992',
    '9007199254740993',
  ])('rejects invalid decimal text %j', (text) => {
    expect(parsePositiveId(text)).toBeNull();
  });

  it('rejects non-positive, unsafe and non-integer numbers', () => {
    for (const value of [0, -1, 1.5, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      expect(parsePositiveId(value)).toBeNull();
    }
  });

  it('never coerces missing values, booleans, arrays or objects into IDs', () => {
    for (const value of [null, undefined, true, [1], { toString: () => '1' }]) {
      expect(parsePositiveId(value)).toBeNull();
    }
  });
});
