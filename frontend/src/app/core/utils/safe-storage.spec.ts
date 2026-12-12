import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { SafeStorage } from './safe-storage';

describe('SafeStorage', () => {
  let service: SafeStorage;

  beforeEach(() => {
    TestBed.configureTestingModule({});
    service = TestBed.inject(SafeStorage);
    sessionStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    sessionStorage.clear();
  });

  it('persists, reads, and removes values from sessionStorage', () => {
    expect(service.setItem('k1', 'v1')).toBe(true);
    expect(service.getItem('k1')).toBe('v1');
    expect(service.removeItem('k1')).toBe(true);
    expect(service.getItem('k1')).toBeNull();
  });

  it('handles storage access exceptions cleanly without throwing', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('Blocked', 'SecurityError');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError');
    });
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new DOMException('Blocked', 'SecurityError');
    });

    expect(service.getItem('k1')).toBeNull();
    expect(service.setItem('k1', 'v1')).toBe(false);
    expect(service.removeItem('k1')).toBe(false);
  });
});
