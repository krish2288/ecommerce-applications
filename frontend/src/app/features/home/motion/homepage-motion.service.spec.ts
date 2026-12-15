import { Component, provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, vi } from 'vitest';
import {
  GSAP_PLUGIN_LOADER,
  HomepageMotionService,
  LoadedGsapPlugins,
} from './homepage-motion.service';

@Component({
  standalone: true,
  template: `
    <div class="js-hero-eyebrow"></div>
    <h1 class="js-hero-title"></h1>
    <img class="js-hero-img" alt="hero" />
    <section class="js-bento-section"><a class="js-bento-card"></a></section>
  `,
  providers: [HomepageMotionService],
})
class MotionHostComponent {}

describe('HomepageMotionService', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function createFakeGsap() {
    const revertSpy = vi.fn();
    const refreshSpy = vi.fn();
    const registerPluginSpy = vi.fn();
    const timelineFromSpy = vi.fn();
    const mmAddSpy = vi.fn((_query: string, cb: () => void) => {
      cb();
      return undefined;
    });

    const fakeGsap = {
      registerPlugin: registerPluginSpy,
      matchMedia: vi.fn(() => ({
        add: mmAddSpy,
        revert: revertSpy,
      })),
      timeline: vi.fn(() => ({
        from: timelineFromSpy,
      })),
      from: vi.fn(),
      fromTo: vi.fn(),
    } as unknown as LoadedGsapPlugins['gsap'];

    const fakeScrollTrigger = {
      refresh: refreshSpy,
    } as unknown as LoadedGsapPlugins['ScrollTrigger'];

    return {
      fakeGsap,
      fakeScrollTrigger,
      revertSpy,
      refreshSpy,
      registerPluginSpy,
      mmAddSpy,
    };
  }

  it('aborts GSAP initialization cleanly if component is destroyed before dynamic import settles', async () => {
    const mocks = createFakeGsap();
    let resolveLoad!: (val: LoadedGsapPlugins) => void;
    const loader = () =>
      new Promise<LoadedGsapPlugins>((res) => {
        resolveLoad = res;
      });

    await TestBed.configureTestingModule({
      imports: [MotionHostComponent],
      providers: [
        provideZonelessChangeDetection(),
        { provide: GSAP_PLUGIN_LOADER, useValue: loader },
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(MotionHostComponent);
    const service = fixture.debugElement.injector.get(HomepageMotionService);

    const initPromise = service.init(fixture.nativeElement as HTMLElement);
    fixture.destroy();

    resolveLoad({ gsap: mocks.fakeGsap, ScrollTrigger: mocks.fakeScrollTrigger });
    await initPromise;

    expect(mocks.registerPluginSpy).not.toHaveBeenCalled();
  });

  it('registers ScrollTrigger, binds matchMedia, and reverts all contexts cleanly on destroy', async () => {
    const mocks = createFakeGsap();
    const originalDescriptor = Object.getOwnPropertyDescriptor(window, 'matchMedia');
    vi.stubGlobal(
      'matchMedia',
      vi.fn().mockImplementation((q: string) => ({
        matches: false,
        media: q,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(() => false),
      })),
    );

    try {
      const mql = window.matchMedia('(forced-colors: active)');
      expect(typeof mql.addListener).toBe('function');
      expect(typeof mql.removeListener).toBe('function');

      await TestBed.configureTestingModule({
        imports: [MotionHostComponent],
        providers: [
          provideZonelessChangeDetection(),
          {
            provide: GSAP_PLUGIN_LOADER,
            useValue: async () => ({
              gsap: mocks.fakeGsap,
              ScrollTrigger: mocks.fakeScrollTrigger,
            }),
          },
        ],
      }).compileComponents();

      const fixture = TestBed.createComponent(MotionHostComponent);
      const service = fixture.debugElement.injector.get(HomepageMotionService);
      await service.init(fixture.nativeElement as HTMLElement);

      expect(mocks.registerPluginSpy).toHaveBeenCalledWith(mocks.fakeScrollTrigger);
      expect(mocks.mmAddSpy).toHaveBeenCalledWith(
        '(prefers-reduced-motion: no-preference)',
        expect.any(Function),
      );

      // Second refresh does not duplicate already-bound cards
      service.refreshDynamicSections(fixture.nativeElement as HTMLElement);
      expect(mocks.refreshSpy).toHaveBeenCalled();

      fixture.destroy();
      expect(mocks.revertSpy).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }

    expect(Object.getOwnPropertyDescriptor(window, 'matchMedia')).toEqual(originalDescriptor);
  });
});
