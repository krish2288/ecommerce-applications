import { OVERLAY_DEFAULT_CONFIG } from '@angular/cdk/overlay';
import { registerLocaleData } from '@angular/common';
import localeIn from '@angular/common/locales/en-IN';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import {
  ApplicationConfig,
  DEFAULT_CURRENCY_CODE,
  LOCALE_ID,
  inject,
  provideAppInitializer,
  provideBrowserGlobalErrorListeners,
} from '@angular/core';
import { provideRouter, withInMemoryScrolling } from '@angular/router';
import { routes } from './app.routes';
import { AuthStore } from './core/auth/auth.store';
import { authInterceptor } from './core/interceptors/auth.interceptor';
import { errorInterceptor } from './core/interceptors/error.interceptor';
import { DEFAULT_CURRENCY_CODE_VALUE, DEFAULT_LOCALE } from './core/utils/monetary.utils';

registerLocaleData(localeIn, DEFAULT_LOCALE);

export const appConfig: ApplicationConfig = {
  providers: [
    { provide: LOCALE_ID, useValue: DEFAULT_LOCALE },
    { provide: DEFAULT_CURRENCY_CODE, useValue: DEFAULT_CURRENCY_CODE_VALUE },
    provideBrowserGlobalErrorListeners(),
    provideRouter(
      routes,
      withInMemoryScrolling({
        scrollPositionRestoration: 'top',
        anchorScrolling: 'enabled',
      }),
    ),
    provideHttpClient(withInterceptors([authInterceptor, errorInterceptor])),
    { provide: OVERLAY_DEFAULT_CONFIG, useValue: { usePopover: false } },
    provideAppInitializer(() => {
      inject(AuthStore).initializeSession();
    }),
  ],
};
