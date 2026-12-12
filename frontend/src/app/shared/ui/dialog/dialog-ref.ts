import { DialogRef } from '@angular/cdk/dialog';
import { Observable } from 'rxjs';

/**
 * Typed handle around Angular CDK `DialogRef` enforcing single-close semantics.
 */
export class BrevikDialogRef<R = unknown> {
  private closedFlag = false;
  readonly closed$: Observable<R | undefined>;

  constructor(private readonly cdkRef: DialogRef<R, unknown>) {
    this.closed$ = cdkRef.closed;
  }

  get isClosed(): boolean {
    return this.closedFlag;
  }

  close(result?: R): void {
    if (this.closedFlag) {
      return;
    }
    this.closedFlag = true;
    this.cdkRef.close(result);
  }

  markDisposed(): void {
    this.closedFlag = true;
  }
}
