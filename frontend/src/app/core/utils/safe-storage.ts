import { Injectable } from '@angular/core';

/**
 * Browser storage wrapper resilient to unavailable `sessionStorage`, SSR contexts,
 * privacy/sandbox `SecurityError`, or quota exhaustion.
 */
@Injectable({ providedIn: 'root' })
export class SafeStorage {
  private getSessionStorage(): Storage | null {
    try {
      if (typeof globalThis === 'undefined' || !('sessionStorage' in globalThis)) {
        return null;
      }
      return globalThis.sessionStorage;
    } catch {
      return null;
    }
  }

  getItem(key: string): string | null {
    const storage = this.getSessionStorage();
    if (!storage) {
      return null;
    }
    try {
      return storage.getItem(key);
    } catch {
      return null;
    }
  }

  setItem(key: string, value: string): boolean {
    const storage = this.getSessionStorage();
    if (!storage) {
      return false;
    }
    try {
      storage.setItem(key, value);
      return true;
    } catch {
      return false;
    }
  }

  removeItem(key: string): boolean {
    const storage = this.getSessionStorage();
    if (!storage) {
      return false;
    }
    try {
      storage.removeItem(key);
      return true;
    } catch {
      return false;
    }
  }
}
