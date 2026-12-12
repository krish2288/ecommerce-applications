import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { Breadcrumb, BreadcrumbItem } from './breadcrumb';

describe('Breadcrumb', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [Breadcrumb],
      providers: [provideZonelessChangeDetection(), provideRouter([])],
    }).compileComponents();
  });

  it('renders ordered breadcrumb links via RouterLink and marks the active item with aria-current=page', async () => {
    const items: readonly BreadcrumbItem[] = [
      { label: 'Home', route: '/' },
      { label: 'Catalog', route: '/catalog', queryParams: { categoryId: 1 } },
      { label: 'Keyboards' },
    ];

    const fixture = TestBed.createComponent(Breadcrumb);
    fixture.componentRef.setInput('items', items);
    await fixture.whenStable();

    const links = Array.from(fixture.nativeElement.querySelectorAll('a')) as HTMLAnchorElement[];
    const current = fixture.nativeElement.querySelector('[aria-current="page"]') as HTMLElement;

    expect(links.length).toBe(2);
    expect(links[0].getAttribute('href')).toBe('/');
    expect(links[1].getAttribute('href')).toBe('/catalog?categoryId=1');
    expect(current.textContent?.trim()).toBe('Keyboards');
  });
});
