import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { vi } from 'vitest';
import { SearchBar } from './search-bar';

describe('SearchBar', () => {
  it('trims query and navigates to /catalog/search?q= on submit, ignoring whitespace-only queries', async () => {
    await TestBed.configureTestingModule({
      imports: [SearchBar],
      providers: [provideZonelessChangeDetection(), provideRouter([])],
    }).compileComponents();

    const router = TestBed.inject(Router);
    const navSpy = vi.spyOn(router, 'navigate').mockResolvedValue(true);

    const fixture = TestBed.createComponent(SearchBar);
    await fixture.whenStable();

    const input = fixture.nativeElement.querySelector('input[type="search"]') as HTMLInputElement;
    const form = fixture.nativeElement.querySelector('form') as HTMLFormElement;

    // Blank submission does not navigate
    input.value = '   ';
    input.dispatchEvent(new Event('input'));
    form.dispatchEvent(new Event('submit'));
    await fixture.whenStable();
    expect(navSpy).not.toHaveBeenCalled();

    // Trimmed non-empty query navigates cleanly
    input.value = '  studio monitor  ';
    input.dispatchEvent(new Event('input'));
    await fixture.whenStable();

    form.dispatchEvent(new Event('submit'));
    await fixture.whenStable();

    expect(navSpy).toHaveBeenCalledWith(['/catalog/search'], {
      queryParams: { q: 'studio monitor' },
    });

    // Clear resets query
    const clearBtn = fixture.nativeElement.querySelector('.search-bar__clear') as HTMLButtonElement;
    clearBtn.click();
    await fixture.whenStable();
    expect(input.value).toBe('');
  });
});
