import { inject, Injectable } from '@angular/core';
import { map, Observable } from 'rxjs';
import { ApiClient, ApiQueryParamValue } from '../../../core/api/api-client';
import { PageResponse } from '../../../core/api/page-response.model';
import {
  NotificationDeliveryStatus,
  NotificationDto,
  NotificationMarkAllReadDto,
  NotificationPageQuery,
  NotificationType,
  NotificationUnreadCountDto,
} from './notification.model';
import { parseStrictPositiveNotificationId } from './notification.utils';

@Injectable({ providedIn: 'root' })
export class NotificationApiService {
  private readonly api = inject(ApiClient);

  getNotifications(
    query: NotificationPageQuery,
  ): Observable<PageResponse<NotificationDto> | null> {
    const params: Record<string, ApiQueryParamValue> = {
      page: query.page,
      size: query.size,
    };
    if (query.type !== null) {
      params['type'] = query.type;
    }
    if (query.unreadOnly) {
      params['unreadOnly'] = true;
    }
    return this.api
      .get<PageResponse<NotificationDto>>('/notifications', { params })
      .pipe(map((res) => res.data));
  }

  getUnreadCount(): Observable<NotificationUnreadCountDto | null> {
    return this.api
      .get<NotificationUnreadCountDto>('/notifications/unread-count')
      .pipe(map((res) => res.data));
  }

  getNotificationById(id: number): Observable<NotificationDto | null> {
    const safeId = parseStrictPositiveNotificationId(id);
    if (safeId === null) {
      throw new Error('Notification identifier must be a positive safe integer.');
    }
    return this.api
      .get<NotificationDto>(`/notifications/${safeId}`)
      .pipe(map((res) => res.data));
  }

  markAsRead(id: number): Observable<NotificationDto | null> {
    const safeId = parseStrictPositiveNotificationId(id);
    if (safeId === null) {
      throw new Error('Notification identifier must be a positive safe integer.');
    }
    return this.api
      .put<NotificationDto>(`/notifications/${safeId}/read`, {})
      .pipe(map((res) => res.data));
  }

  markAllAsRead(): Observable<NotificationMarkAllReadDto | null> {
    return this.api
      .put<NotificationMarkAllReadDto>('/notifications/read-all', {})
      .pipe(map((res) => res.data));
  }

  /** Admin delivery queue lookup (`GET /api/notifications/admin`, ADMIN role). */
  getAdminNotifications(query: {
    readonly page?: number;
    readonly size?: number;
    readonly type?: NotificationType | null;
    readonly deliveryStatus?: NotificationDeliveryStatus | null;
  } = {}): Observable<PageResponse<NotificationDto> | null> {
    const safePage = Number.isSafeInteger(query.page) && (query.page ?? 0) >= 0 ? (query.page as number) : 0;
    const safeSize =
      Number.isSafeInteger(query.size) && (query.size ?? 20) >= 1 && (query.size ?? 20) <= 100
        ? (query.size as number)
        : 20;
    const params: Record<string, ApiQueryParamValue> = {
      page: safePage,
      size: safeSize,
    };
    if (query.type) {
      params['type'] = query.type;
    }
    if (query.deliveryStatus) {
      params['deliveryStatus'] = query.deliveryStatus;
    }
    return this.api
      .get<PageResponse<NotificationDto>>('/notifications/admin', { params })
      .pipe(map((res) => res.data ?? null));
  }

  /** Triggers a bounded admin retry for a failed notification (`POST /api/notifications/{id}/retry`, zero auto-retry). */
  retryAdminNotification(
    id: number,
    simulatedOutcome?: 'SENT' | 'FAILED' | null,
  ): Observable<NotificationDto | null> {
    const safeId = parseStrictPositiveNotificationId(id);
    if (safeId === null) {
      throw new Error('Notification identifier must be a positive safe integer.');
    }
    const body = simulatedOutcome ? { simulatedOutcome } : {};
    return this.api
      .post<NotificationDto>(`/notifications/${safeId}/retry`, body)
      .pipe(map((res) => res.data ?? null));
  }
}
