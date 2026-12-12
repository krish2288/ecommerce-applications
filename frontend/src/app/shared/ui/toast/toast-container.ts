import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { Icon, IconName } from '../icon/icon';
import { ToastVariant } from './toast.model';
import { ToastService } from './toast.service';

const TOAST_ICON_MAP: Readonly<Record<ToastVariant, IconName>> = {
  success: 'check-circle',
  warning: 'alert',
  error: 'alert',
  info: 'info',
};

@Component({
  selector: 'app-toast-container',
  standalone: true,
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './toast-container.html',
  styleUrl: './toast-container.scss',
})
export class ToastContainer {
  protected readonly toastService = inject(ToastService);

  protected iconFor(variant: ToastVariant): IconName {
    return TOAST_ICON_MAP[variant];
  }
}
