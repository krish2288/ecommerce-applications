-- Replace real publisher and brand demo seed records with fictional catalog items.
-- Restricted strictly to unmodified V2 demo seeds (binary-exact name, description, brand, and image_url)
-- so independently created, case-adjusted, or image-customized catalog records are never overwritten.

UPDATE products
SET name = 'Readable Code Workbook',
    description = 'Fictional demo catalog item: practical workbook on code clarity, refactoring, and maintainable software craftsmanship.',
    brand = 'Brevik Press',
    image_url = '/images/products/bk-001-readable-code-workbook.webp'
WHERE sku = 'BK-001'
  AND category_id = 4
  AND name COLLATE utf8mb4_bin = 'Clean Code'
  AND description COLLATE utf8mb4_bin = 'A handbook of agile software craftsmanship'
  AND brand COLLATE utf8mb4_bin = 'Prentice Hall'
  AND image_url COLLATE utf8mb4_bin = 'https://placehold.co/400x300/f59e0b/ffffff?text=Clean+Code';

UPDATE products
SET name = 'Software Design Pattern Lab',
    description = 'Fictional demo catalog item: hands-on guide to reusable object-oriented architecture and software design patterns.',
    brand = 'Brevik Press',
    image_url = '/images/products/bk-002-software-design-pattern-lab.webp'
WHERE sku = 'BK-002'
  AND category_id = 4
  AND name COLLATE utf8mb4_bin = 'Design Patterns'
  AND description COLLATE utf8mb4_bin = 'Elements of reusable object-oriented software'
  AND brand COLLATE utf8mb4_bin = 'Addison-Wesley'
  AND image_url COLLATE utf8mb4_bin = 'https://placehold.co/400x300/f59e0b/ffffff?text=Design+Patterns';

UPDATE products
SET name = 'Java Service Workshop',
    description = 'Fictional demo catalog item: comprehensive workshop on building resilient Java backend services and APIs.',
    brand = 'Brevik Press',
    image_url = '/images/products/bk-003-java-service-workshop.webp'
WHERE sku = 'BK-003'
  AND category_id = 4
  AND name COLLATE utf8mb4_bin = 'Spring Boot in Action'
  AND description COLLATE utf8mb4_bin = 'Comprehensive guide to Spring Boot'
  AND brand COLLATE utf8mb4_bin = 'Manning'
  AND image_url COLLATE utf8mb4_bin = 'https://placehold.co/400x300/f59e0b/ffffff?text=Spring+Boot';

UPDATE products
SET name = 'Distributed Service Fieldbook',
    description = 'Fictional demo catalog item: field guide to distributed service architecture, messaging, and resilient data workflows.',
    brand = 'Brevik Press',
    image_url = '/images/products/bk-004-distributed-service-fieldbook.webp'
WHERE sku = 'BK-004'
  AND category_id = 4
  AND name COLLATE utf8mb4_bin = 'Microservices Patterns'
  AND description COLLATE utf8mb4_bin = 'With examples in Java'
  AND brand COLLATE utf8mb4_bin = 'Manning'
  AND image_url COLLATE utf8mb4_bin = 'https://placehold.co/400x300/f59e0b/ffffff?text=Microservices';

UPDATE products
SET name = 'Modern Web UI Workshop',
    description = 'Fictional demo catalog item: structured workshop on building modular TypeScript web applications and reactive UI state.',
    brand = 'Brevik Press',
    image_url = '/images/products/bk-005-modern-web-ui-workshop.webp'
WHERE sku = 'BK-005'
  AND category_id = 4
  AND name COLLATE utf8mb4_bin = 'Angular in Action'
  AND description COLLATE utf8mb4_bin = 'Build web applications with Angular'
  AND brand COLLATE utf8mb4_bin = 'Manning'
  AND image_url COLLATE utf8mb4_bin = 'https://placehold.co/400x300/f59e0b/ffffff?text=Angular';

UPDATE products
SET name = 'Insulated Stainless Steel Water Bottle 1L',
    description = 'Fictional demo catalog item: unbranded double-wall insulated stainless steel 1-litre water bottle for training and travel.',
    brand = 'TrailVessel',
    image_url = '/images/products/spt-004-stainless-steel-water-bottle.webp'
WHERE sku = 'SPT-004'
  AND category_id = 5
  AND name COLLATE utf8mb4_bin = 'Water Bottle 1L'
  AND description COLLATE utf8mb4_bin = 'Insulated stainless steel water bottle'
  AND brand COLLATE utf8mb4_bin = 'HydroFlask'
  AND image_url COLLATE utf8mb4_bin = 'https://placehold.co/400x300/ef4444/ffffff?text=Water+Bottle';
