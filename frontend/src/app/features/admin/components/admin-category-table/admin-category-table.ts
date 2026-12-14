import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { Badge } from '../../../../shared/ui/badge/badge';
import { Button } from '../../../../shared/ui/button/button';
import { Icon } from '../../../../shared/ui/icon/icon';
import { CategoryDto } from '../../../catalog/data/category.model';
import { resolveCategoryImage } from '../../../catalog/data/product.model';

@Component({
  selector: 'app-admin-category-table',
  standalone: true,
  imports: [DatePipe, Badge, Button, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './admin-category-table.html',
  styleUrl: './admin-category-table.scss',
})
export class AdminCategoryTable {
  readonly categories = input.required<readonly CategoryDto[]>();
  readonly busy = input<boolean>(false);

  readonly editRequested = output<CategoryDto>();
  readonly deactivateRequested = output<CategoryDto>();

  protected categoryImage(category: CategoryDto): string | null {
    return resolveCategoryImage(category.name);
  }
}
