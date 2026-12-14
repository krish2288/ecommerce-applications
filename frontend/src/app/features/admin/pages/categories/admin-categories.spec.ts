import { computed, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { vi } from 'vitest';
import { ApiClient } from '../../../../core/api/api-client';
import { AuthUser } from '../../../../core/auth/auth.model';
import { AuthStore } from '../../../../core/auth/auth.store';
import { ApiError } from '../../../../core/errors/api-error.model';
import { ConfirmDialogService } from '../../../../shared/ui/confirm-dialog/confirm-dialog.service';
import { CategoryDto } from '../../../catalog/data/category.model';
import { AdminCategoriesPage } from './admin-categories';

describe('AdminCategoriesPage', () => {
  const sampleCategories: CategoryDto[] = [
    {
      id: 1,
      name: 'Electronics',
      description: 'Precision audio and hardware',
      status: 'ACTIVE',
      createdAt: '2026-12-01T00:00:00Z',
    },
    {
      id: 2,
      name: 'Atelier Lighting',
      description: 'Minimalist architectural lamps',
      status: 'ACTIVE',
      createdAt: '2026-12-02T00:00:00Z',
    },
  ];

  function setupPage(confirmResult = false) {
    let list = [...sampleCategories];
    const getSpy = vi.fn().mockImplementation((endpoint: string) => {
      if (endpoint === '/categories/1') {
        return of({ success: true, message: 'OK', data: sampleCategories[0], timestamp: '' });
      }
      return of({ success: true, message: 'OK', data: list, timestamp: '' });
    });
    const postSpy = vi.fn().mockImplementation((_ep: string, body: { name: string; description?: string }) => {
      const created: CategoryDto = {
        id: 10,
        name: body.name,
        description: body.description ?? null,
        status: 'ACTIVE',
        createdAt: '2026-12-14T00:00:00Z',
      };
      list = [...list, created];
      return of({ success: true, message: 'OK', data: created, timestamp: '' });
    });
    const putSpy = vi.fn().mockImplementation((_ep: string, body: { name: string; description?: string }) => {
      const updated = { ...sampleCategories[0], name: body.name };
      list = [updated, sampleCategories[1]];
      return of({ success: true, message: 'OK', data: updated, timestamp: '' });
    });
    const deleteSpy = vi.fn().mockReturnValue(of({ success: true, message: 'OK', data: null, timestamp: '' }));
    const confirmSpy = vi.fn().mockReturnValue(of(confirmResult));

    TestBed.configureTestingModule({
      imports: [AdminCategoriesPage],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        { provide: ApiClient, useValue: { get: getSpy, post: postSpy, put: putSpy, delete: deleteSpy } },
        { provide: ConfirmDialogService, useValue: { confirm: confirmSpy } },
        {
          provide: AuthStore,
          useValue: {
            isAuthenticated: computed(() => true),
            isAdmin: computed(() => true),
            sessionEpoch: signal(1).asReadonly(),
            user: signal<AuthUser | null>({
              userId: 1,
              email: 'admin@brevik.test',
              firstName: 'Ops',
              lastName: 'Admin',
              role: 'ADMIN',
            }).asReadonly(),
            getValidToken: () => 'admin-jwt',
          },
        },
      ],
    });

    const fixture = TestBed.createComponent(AdminCategoriesPage);
    return { fixture, getSpy, postSpy, putSpy, deleteSpy, confirmSpy };
  }

  it('renders active categories without product N+1 calls, separates filtered vs total counts, and enforces deactivate cancel/in-use/confirm', async () => {
    const { fixture, getSpy, deleteSpy, confirmSpy } = setupPage(false);
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('Active Categories');
    expect(el.textContent).toContain('2 total active');
    expect(el.textContent).toContain('Electronics');
    expect(el.textContent).toContain('Atelier Lighting');
    expect(getSpy).not.toHaveBeenCalledWith(expect.stringContaining('/products'));

    // Local search separates matching count from global active total
    const filterInput = el.querySelector('input[name="categorySearch"]') as HTMLInputElement;
    filterInput.value = 'Atelier';
    filterInput.dispatchEvent(new Event('input', { bubbles: true }));
    await fixture.whenStable();
    expect(el.textContent).toContain('1 matching (of 2 active)');

    const clearBtn = Array.from(el.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Clear Filter'),
    ) as HTMLButtonElement;
    clearBtn.click();
    await fixture.whenStable();
    expect(el.textContent).toContain('2 total active');

    // Click Deactivate -> fetches authoritative target -> dialog cancelled -> ZERO DELETE calls
    const deactivateBtn = Array.from(el.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Deactivate'),
    ) as HTMLButtonElement;
    deactivateBtn.click();
    await fixture.whenStable();

    expect(getSpy).toHaveBeenCalledWith('/categories/1');
    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(confirmSpy.mock.calls[0][0].message).toContain('CATEGORY_IN_USE');
    expect(deleteSpy).not.toHaveBeenCalled();

    // Confirming when CATEGORY_IN_USE occurs surfaces dependency alert
    confirmSpy.mockReturnValueOnce(of(true));
    deleteSpy.mockReturnValueOnce(
      throwError(
        () =>
          new ApiError({
            kind: 'VALIDATION',
            status: 400,
            errorCode: 'CATEGORY_IN_USE',
            message: 'Cannot deactivate category while active products still reference it',
            fieldErrors: null,
            requestId: null,
            timestamp: null,
            path: '/categories/1',
            isNetworkError: false,
          }),
      ),
    );
    deactivateBtn.click();
    await fixture.whenStable();
    expect(deleteSpy).toHaveBeenCalledWith('/categories/1');
    expect(el.textContent).toContain('Category Still In Use by Active Products');
    expect(el.textContent).toContain('Open Active Products');
  });

  it('validates create drawer with pinned footer, honest curated vs stone fallback preview, and immutable schema fields only', async () => {
    const { fixture, postSpy, putSpy } = setupPage(false);
    await fixture.whenStable();

    const el = fixture.nativeElement as HTMLElement;
    const addBtn = Array.from(el.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Add Category'),
    ) as HTMLButtonElement;
    addBtn.click();
    await fixture.whenStable();

    expect(document.body.querySelector('.ui-drawer__footer .acf-actions')).toBeTruthy();
    expect(document.body.querySelector('.acf-form .acf-actions')).toBeNull();
    expect(document.body.querySelector('.acf-form input[name="imageUrl"]')).toBeNull();

    // Empty name validation blocks POST
    const createSubmit = Array.from(document.body.querySelectorAll('.ui-drawer__footer button')).find((b) =>
      b.textContent?.includes('Create Category'),
    ) as HTMLButtonElement;
    createSubmit.click();
    await fixture.whenStable();
    expect(postSpy).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('Category name is required.');

    // Custom name shows honest fallback preview; known name shows curated artwork preview
    const nameInput = document.body.querySelector('.acf-form input[name="name"]') as HTMLInputElement;
    const descInput = document.body.querySelector('.acf-form textarea[name="description"]') as HTMLTextAreaElement;

    nameInput.value = 'Ceramics';
    nameInput.dispatchEvent(new Event('input', { bubbles: true }));
    await fixture.whenStable();
    expect(document.body.textContent).toContain('Studio Icon Frame (Default)');

    nameInput.value = 'Electronics';
    nameInput.dispatchEvent(new Event('input', { bubbles: true }));
    await fixture.whenStable();
    expect(document.body.textContent).toContain('Curated Department Artwork');

    nameInput.value = 'Studio Acoustics';
    nameInput.dispatchEvent(new Event('input', { bubbles: true }));
    descInput.value = 'Quiet workspace acoustic panels';
    descInput.dispatchEvent(new Event('input', { bubbles: true }));
    await fixture.whenStable();

    createSubmit.click();
    await fixture.whenStable();
    expect(postSpy).toHaveBeenCalledWith('/categories', {
      name: 'Studio Acoustics',
      description: 'Quiet workspace acoustic panels',
    });

    // Open Edit for category #1 and verify PUT saves cleanly without invented fields
    const editBtn = Array.from(el.querySelectorAll('button')).find((b) =>
      b.textContent?.trim() === 'Edit',
    ) as HTMLButtonElement;
    editBtn.click();
    await fixture.whenStable();

    const editName = document.body.querySelector('.acf-form input[name="name"]') as HTMLInputElement;
    editName.value = 'Electronics Pro';
    editName.dispatchEvent(new Event('input', { bubbles: true }));
    await fixture.whenStable();

    const saveBtn = Array.from(document.body.querySelectorAll('.ui-drawer__footer button')).find((b) =>
      b.textContent?.includes('Save Category Changes'),
    ) as HTMLButtonElement;
    saveBtn.click();
    await fixture.whenStable();
    expect(putSpy).toHaveBeenCalledWith('/categories/1', {
      name: 'Electronics Pro',
      description: 'Precision audio and hardware',
    });
  });
});
