import { DestroyRef, inject, Injectable, InjectionToken } from '@angular/core';

export interface LoadedGsapPlugins {
  readonly gsap: typeof import('gsap').gsap;
  readonly ScrollTrigger: typeof import('gsap/ScrollTrigger').ScrollTrigger;
}

export const GSAP_PLUGIN_LOADER = new InjectionToken<() => Promise<LoadedGsapPlugins>>(
  'GSAP_PLUGIN_LOADER',
  {
    providedIn: 'root',
    factory: () => async () => {
      const [{ gsap }, { ScrollTrigger }] = await Promise.all([
        import('gsap'),
        import('gsap/ScrollTrigger'),
      ]);
      return { gsap, ScrollTrigger };
    },
  },
);

/**
 * Component-scoped homepage motion coordinator using lazy dynamic `import('gsap')`.
 * Never marks root-level providers so GSAP & ScrollTrigger remain isolated inside the
 * lazy homepage bundle, honor `prefers-reduced-motion: reduce`, and revert cleanly on destroy.
 */
@Injectable()
export class HomepageMotionService {
  private readonly destroyRef = inject(DestroyRef);
  private readonly loadPlugins = inject(GSAP_PLUGIN_LOADER);

  private isDestroyed = false;
  private initialized = false;
  private gsapRef: LoadedGsapPlugins['gsap'] | null = null;
  private scrollTriggerRef: LoadedGsapPlugins['ScrollTrigger'] | null = null;
  private mm: ReturnType<LoadedGsapPlugins['gsap']['matchMedia']> | null = null;

  constructor() {
    this.destroyRef.onDestroy(() => {
      this.destroy();
    });
  }

  async init(rootElement: HTMLElement): Promise<void> {
    if (this.initialized || this.isDestroyed || typeof window === 'undefined') {
      return;
    }
    this.initialized = true;

    try {
      const { gsap, ScrollTrigger } = await this.loadPlugins();
      if (this.isDestroyed) {
        return;
      }

      gsap.registerPlugin(ScrollTrigger);
      this.gsapRef = gsap;
      this.scrollTriggerRef = ScrollTrigger;
      this.mm = gsap.matchMedia();

      this.mm.add('(prefers-reduced-motion: no-preference)', () => {
        this.runHeroSequence(gsap, rootElement);
        this.bindSpotlightParallax(gsap, rootElement);
        this.bindDynamicReveals(gsap, rootElement);
      });
    } catch {
      // Progressive enhancement: baseline CSS renders everything visible if motion fails to load.
    }
  }

  refreshDynamicSections(rootElement: HTMLElement): void {
    if (
      this.isDestroyed ||
      !this.gsapRef ||
      !this.mm ||
      typeof window === 'undefined' ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      return;
    }

    const gsap = this.gsapRef;
    this.mm.add('(prefers-reduced-motion: no-preference)', () => {
      this.bindDynamicReveals(gsap, rootElement);
    });
    this.scrollTriggerRef?.refresh();
  }

  destroy(): void {
    this.isDestroyed = true;
    this.mm?.revert();
    this.mm = null;
    this.gsapRef = null;
    this.scrollTriggerRef = null;
  }

  private runHeroSequence(gsap: LoadedGsapPlugins['gsap'], root: HTMLElement): void {
    const heroImg = root.querySelector('.js-hero-img');
    const eyebrow = root.querySelector('.js-hero-eyebrow');
    const title = root.querySelector('.js-hero-title');
    const subtitle = root.querySelector('.js-hero-subtitle');
    const actions = root.querySelector('.js-hero-actions');

    // Reconciled total hero timeline: 860ms settle inside the 1100ms token (`< 1200ms` spec cap).
    const tl = gsap.timeline({ defaults: { ease: 'power3.out' } });

    if (heroImg) {
      tl.from(heroImg, { scale: 1.035, opacity: 0.94, duration: 0.62 }, 0);
    }
    if (eyebrow) {
      tl.from(eyebrow, { y: 10, opacity: 0.85, duration: 0.56 }, 0);
    }
    if (title) {
      tl.from(title, { y: 14, opacity: 0.9, duration: 0.62 }, 0.08);
    }
    if (subtitle) {
      tl.from(subtitle, { y: 12, opacity: 0.9, duration: 0.6 }, 0.16);
    }
    if (actions) {
      tl.from(actions, { y: 10, opacity: 0.92, duration: 0.58 }, 0.24);
    }
  }

  private bindSpotlightParallax(gsap: LoadedGsapPlugins['gsap'], root: HTMLElement): void {
    const section = root.querySelector('.js-spotlight-section');
    const img = root.querySelector('.js-spotlight-img');
    if (!section || !img || section.getAttribute('data-motion-spotlight') === 'bound') {
      return;
    }
    section.setAttribute('data-motion-spotlight', 'bound');

    gsap.fromTo(
      img,
      { y: -14 },
      {
        y: 14,
        ease: 'none',
        scrollTrigger: {
          trigger: section,
          start: 'top bottom',
          end: 'bottom top',
          scrub: 0.6,
        },
      },
    );
  }

  private bindDynamicReveals(gsap: LoadedGsapPlugins['gsap'], root: HTMLElement): void {
    const bentoCards = Array.from(
      root.querySelectorAll('.js-bento-card:not([data-motion-bound="true"])'),
    );
    if (bentoCards.length > 0) {
      bentoCards.forEach((el) => el.setAttribute('data-motion-bound', 'true'));
      const bentoSection = root.querySelector('.js-bento-section') ?? bentoCards[0];
      gsap.from(bentoCards, {
        y: 16,
        opacity: 0.92,
        duration: 0.56,
        stagger: 0.06,
        ease: 'power2.out',
        scrollTrigger: {
          trigger: bentoSection,
          start: 'top 86%',
          once: true,
        },
      });
    }

    const editorialCards = Array.from(
      root.querySelectorAll('.js-editorial-card:not([data-motion-bound="true"])'),
    );
    if (editorialCards.length > 0) {
      editorialCards.forEach((el) => el.setAttribute('data-motion-bound', 'true'));
      const editorialSection = root.querySelector('.js-editorial-section') ?? editorialCards[0];
      gsap.from(editorialCards, {
        y: 16,
        opacity: 0.94,
        duration: 0.58,
        stagger: 0.06,
        ease: 'power2.out',
        scrollTrigger: {
          trigger: editorialSection,
          start: 'top 86%',
          once: true,
        },
      });
    }
  }
}
