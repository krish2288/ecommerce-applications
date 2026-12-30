package com.ecommerce.catalog.service;

import com.ecommerce.catalog.dto.CategoryDTO;
import com.ecommerce.catalog.dto.ProductDTO;
import com.ecommerce.catalog.dto.ProductNameSearch;
import com.ecommerce.catalog.entity.Category;
import com.ecommerce.catalog.entity.Product;
import com.ecommerce.catalog.exception.DuplicateResourceException;
import com.ecommerce.catalog.exception.InvalidRequestException;
import com.ecommerce.catalog.exception.ResourceNotFoundException;
import com.ecommerce.catalog.repository.CategoryRepository;
import com.ecommerce.catalog.repository.ProductRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Sort;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

import java.math.BigDecimal;
import java.sql.SQLException;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;

/**
 * Core catalog domain service managing products, categories, search, and filtering.
 */
@Service
@Transactional(readOnly = true)
public class ProductService {

    private static final Logger logger = LoggerFactory.getLogger(ProductService.class);
    private static final int MAX_PAGE_SIZE = 100;
    private static final int MAX_LOCK_RETRY_ATTEMPTS = 3;
    private static final int MYSQL_DUPLICATE_KEY_ERROR = 1062;
    private static final Set<String> ALLOWED_SORT_FIELDS = Set.of(
            "id", "name", "price", "finalPrice", "rating", "createdAt", "updatedAt");

    private final ProductRepository productRepository;
    private final CategoryRepository categoryRepository;
    private TransactionTemplate updateTransactionTemplate;

    public ProductService(ProductRepository productRepository, CategoryRepository categoryRepository) {
        this.productRepository = productRepository;
        this.categoryRepository = categoryRepository;
    }

    @Autowired(required = false)
    void setTransactionManager(PlatformTransactionManager transactionManager) {
        if (transactionManager != null) {
            this.updateTransactionTemplate = new TransactionTemplate(transactionManager);
        }
    }

    public Page<ProductDTO> getAllProducts(int page, int size, String sortBy, String sortDir) {
        Pageable pageable = buildSortedPageable(page, size, sortBy, sortDir);
        // Paginate at the database level so large catalogs never load fully into JVM memory.
        Page<Product> productPage = productRepository.findByStatus(Product.ProductStatus.ACTIVE, pageable);
        return mapPageToDTO(productPage);
    }

    public ProductDTO getProductById(Long id) {
        Product product = productRepository.findById(id)
                .orElseThrow(() -> new ResourceNotFoundException("Product not found with id: " + id));
        String categoryName = categoryRepository.findById(product.getCategoryId())
                .map(Category::getName)
                .orElse(null);
        return mapToDTO(product, categoryName);
    }

    public ProductNameSearch findProductNames(String keyword) {
        // One extra row detects overflow without counting or returning an incomplete set of IDs.
        int limit = 500;
        List<ProductNameSearch.Match> matches = productRepository.findByStatusAndNameContainingIgnoreCaseOrderByIdAsc(
                Product.ProductStatus.ACTIVE, keyword.trim(), PageRequest.of(0, limit + 1));
        return matches.size() > limit
                ? new ProductNameSearch(List.of(), true)
                : new ProductNameSearch(matches, false);
    }

    public Page<ProductDTO> searchProducts(String keyword, int page, int size) {
        if (keyword == null || keyword.trim().isEmpty()) {
            throw new InvalidRequestException("Search keyword must not be blank", "INVALID_SEARCH_KEYWORD");
        }
        Pageable pageable = buildPageable(page, size);
        return mapPageToDTO(productRepository.searchProducts(keyword.trim(), pageable));
    }

    public Page<ProductDTO> getProductsByCategory(Long categoryId, int page, int size) {
        if (!categoryRepository.existsById(categoryId)) {
            throw new ResourceNotFoundException("Category not found with id: " + categoryId);
        }
        Pageable pageable = buildPageable(page, size);
        return mapPageToDTO(
                productRepository.findByCategoryIdAndStatus(categoryId, Product.ProductStatus.ACTIVE, pageable));
    }

    public Page<ProductDTO> getFilteredProducts(
            Long categoryId,
            String brand,
            BigDecimal minPrice,
            BigDecimal maxPrice,
            int page,
            int size,
            String sortBy,
            String sortDir) {

        validatePriceRange(minPrice, maxPrice);
        String normalizedBrand = (brand != null && !brand.trim().isEmpty()) ? brand.trim() : null;
        Pageable pageable = buildSortedPageable(page, size, sortBy, sortDir);

        return mapPageToDTO(
                productRepository.findFilteredProducts(categoryId, normalizedBrand, minPrice, maxPrice, pageable));
    }

    public List<ProductDTO> getTopRatedProducts(int limit) {
        if (limit < 1 || limit > MAX_PAGE_SIZE) {
            throw new InvalidRequestException(
                    "Limit must be between 1 and " + MAX_PAGE_SIZE, "INVALID_PAGINATION");
        }
        Pageable pageable = PageRequest.of(0, limit);
        return mapListToDTO(productRepository.findTopRatedProducts(pageable));
    }

    @Transactional
    public ProductDTO createProduct(ProductDTO.CreateRequest request) {
        String normalizedSku = request.getSku().trim();
        if (productRepository.existsBySku(normalizedSku)) {
            throw new DuplicateResourceException("Product with SKU already exists", "DUPLICATE_SKU");
        }

        // Lock target category FOR UPDATE before inserting an ACTIVE product so concurrent
        // category deactivation cannot commit in parallel under MySQL REPEATABLE READ.
        Category category = requireActiveCategoryForUpdate(request.getCategoryId());

        Product product = new Product();
        product.setSku(normalizedSku);
        product.setName(request.getName().trim());
        product.setDescription(request.getDescription());
        product.setCategoryId(category.getId());
        product.setBrand(trimToNull(request.getBrand()));
        product.setPrice(request.getPrice());
        product.setDiscountPercentage(request.getDiscountPercentage() != null
                ? request.getDiscountPercentage() : BigDecimal.ZERO);
        product.setImageUrl(trimToNull(request.getImageUrl()));
        product.setStatus(Product.ProductStatus.ACTIVE);
        product.calculateFinalPrice();

        try {
            product = productRepository.save(product);
            productRepository.flush();
        } catch (DataIntegrityViolationException ex) {
            if (isDuplicateKeyViolation(ex)) {
                throw new DuplicateResourceException("Product with SKU already exists", "DUPLICATE_SKU");
            }
            throw ex;
        }
        logger.info("Product created: id={}, sku={}", product.getId(), product.getSku());
        return mapToDTO(product, category.getName());
    }

    /**
     * Updates a product while preserving strict Category -> Product pessimistic lock ordering.
     * Uses Propagation.SUPPORTS so direct controller callers avoid an extra read-only outer
     * transaction while participating safely if an active read-write transaction already exists.
     */
    @Transactional(propagation = Propagation.SUPPORTS)
    public ProductDTO updateProduct(Long id, ProductDTO.UpdateRequest request) {
        Product.ProductStatus requestedStatus = request.getStatus() != null
                ? parseProductStatus(request.getStatus())
                : null;
        String validatedName = null;
        if (request.getName() != null) {
            validatedName = request.getName().trim();
            if (validatedName.isEmpty()) {
                throw new InvalidRequestException("Product name must not be blank", "INVALID_PRODUCT_NAME");
            }
        }

        for (int attempt = 0; attempt < MAX_LOCK_RETRY_ATTEMPTS; attempt++) {
            try {
                final String resolvedName = validatedName;
                if (updateTransactionTemplate != null) {
                    return updateTransactionTemplate.execute(
                            status -> executeUpdateProductAttempt(id, request, requestedStatus, resolvedName));
                }
                return executeUpdateProductAttempt(id, request, requestedStatus, resolvedName);
            } catch (LockOrderRetryException ignored) {
                logger.debug("Retrying updateProduct due to concurrent category change on product id={}", id);
            }
        }

        throw new InvalidRequestException(
                "Product category changed concurrently during update; please retry",
                "CONCURRENT_PRODUCT_UPDATE");
    }

    private ProductDTO executeUpdateProductAttempt(
            Long id,
            ProductDTO.UpdateRequest request,
            Product.ProductStatus requestedStatus,
            String validatedName) {

        Category lockedCategory = null;
        if (request.getCategoryId() != null) {
            lockedCategory = requireActiveCategoryForUpdate(request.getCategoryId());
        } else if (requestedStatus == null || requestedStatus == Product.ProductStatus.ACTIVE) {
            // Read scalar category/status without loading Product into L1 cache, then acquire
            // Category lock before Product lock to preserve the global Category -> Product DAG.
            ProductRepository.ProductLockState lockState = productRepository.findLockStateById(id)
                    .orElseThrow(() -> new ResourceNotFoundException("Product not found with id: " + id));
            if (requestedStatus == Product.ProductStatus.ACTIVE
                    || lockState.getStatus() == Product.ProductStatus.ACTIVE) {
                lockedCategory = categoryRepository.findByIdForUpdate(lockState.getCategoryId())
                        .orElseThrow(() -> new ResourceNotFoundException(
                                "Category not found with id: " + lockState.getCategoryId()));
            }
        }

        Product product = productRepository.findByIdForUpdate(id)
                .orElseThrow(() -> new ResourceNotFoundException("Product not found with id: " + id));

        Product.ProductStatus resultingStatus = requestedStatus != null ? requestedStatus : product.getStatus();
        if (request.getCategoryId() != null) {
            product.setCategoryId(lockedCategory.getId());
        } else if (resultingStatus == Product.ProductStatus.ACTIVE) {
            if (lockedCategory == null || !product.getCategoryId().equals(lockedCategory.getId())) {
                throw new LockOrderRetryException();
            }
            if (lockedCategory.getStatus() != Category.CategoryStatus.ACTIVE) {
                throw new InvalidRequestException(
                        "Category is not active: " + lockedCategory.getId(), "INACTIVE_CATEGORY");
            }
        }

        if (validatedName != null) {
            product.setName(validatedName);
        }
        if (request.getDescription() != null) {
            product.setDescription(request.getDescription());
        }
        if (request.getBrand() != null) {
            product.setBrand(trimToNull(request.getBrand()));
        }
        if (request.getPrice() != null) {
            product.setPrice(request.getPrice());
        }
        if (request.getDiscountPercentage() != null) {
            product.setDiscountPercentage(request.getDiscountPercentage());
        }
        if (request.getImageUrl() != null) {
            product.setImageUrl(trimToNull(request.getImageUrl()));
        }
        if (requestedStatus != null) {
            product.setStatus(requestedStatus);
        }

        product.calculateFinalPrice();
        product = productRepository.save(product);
        logger.info("Product updated: id={}", product.getId());

        String categoryName = lockedCategory != null
                ? lockedCategory.getName()
                : categoryRepository.findById(product.getCategoryId()).map(Category::getName).orElse(null);
        return mapToDTO(product, categoryName);
    }

    @Transactional
    public void deleteProduct(Long id) {
        Product product = productRepository.findByIdForUpdate(id)
                .orElseThrow(() -> new ResourceNotFoundException("Product not found with id: " + id));
        // Soft-deactivate products so historical order items retain valid catalog references.
        product.setStatus(Product.ProductStatus.INACTIVE);
        productRepository.save(product);
        logger.info("Product deactivated: id={}", product.getId());
    }

    public List<CategoryDTO> getAllCategories() {
        return categoryRepository.findByStatus(Category.CategoryStatus.ACTIVE)
                .stream().map(this::mapCategoryToDTO).toList();
    }

    public CategoryDTO getCategoryById(Long id) {
        Category category = categoryRepository.findById(id)
                .orElseThrow(() -> new ResourceNotFoundException("Category not found with id: " + id));
        return mapCategoryToDTO(category);
    }

    @Transactional
    public CategoryDTO createCategory(CategoryDTO.CreateRequest request) {
        String normalizedName = request.getName().trim();
        if (categoryRepository.existsByNameIgnoreCase(normalizedName)) {
            throw new DuplicateResourceException("Category with this name already exists", "DUPLICATE_CATEGORY");
        }
        Category category = new Category(normalizedName, trimToNull(request.getDescription()));
        try {
            category = categoryRepository.save(category);
            categoryRepository.flush();
        } catch (DataIntegrityViolationException ex) {
            if (isDuplicateKeyViolation(ex)) {
                throw new DuplicateResourceException("Category with this name already exists", "DUPLICATE_CATEGORY");
            }
            throw ex;
        }
        logger.info("Category created: id={}", category.getId());
        return mapCategoryToDTO(category);
    }

    @Transactional
    public CategoryDTO updateCategory(Long id, CategoryDTO.CreateRequest request) {
        Category category = categoryRepository.findByIdForUpdate(id)
                .orElseThrow(() -> new ResourceNotFoundException("Category not found with id: " + id));
        if (category.getStatus() != Category.CategoryStatus.ACTIVE) {
            throw new InvalidRequestException("Category is not active: " + id, "INACTIVE_CATEGORY");
        }
        String normalizedName = request.getName().trim();
        if (categoryRepository.existsByNameIgnoreCaseAndIdNot(normalizedName, id)) {
            throw new DuplicateResourceException("Category with this name already exists", "DUPLICATE_CATEGORY");
        }
        category.setName(normalizedName);
        if (request.getDescription() != null) {
            category.setDescription(trimToNull(request.getDescription()));
        }
        try {
            category = categoryRepository.save(category);
            categoryRepository.flush();
        } catch (DataIntegrityViolationException ex) {
            if (isDuplicateKeyViolation(ex)) {
                throw new DuplicateResourceException("Category with this name already exists", "DUPLICATE_CATEGORY");
            }
            throw ex;
        }
        return mapCategoryToDTO(category);
    }

    @Transactional
    public void deleteCategory(Long id) {
        // Lock Category row FIRST, then issue an authoritative FOR UPDATE current read on products
        // so active-product checks never rely on a stale REPEATABLE READ MVCC snapshot.
        Category category = categoryRepository.findByIdForUpdate(id)
                .orElseThrow(() -> new ResourceNotFoundException("Category not found with id: " + id));
        List<Product> activeProducts = productRepository.findByCategoryIdAndStatusForUpdate(
                id, Product.ProductStatus.ACTIVE, PageRequest.of(0, 1));
        if (!activeProducts.isEmpty()) {
            throw new InvalidRequestException(
                    "Cannot deactivate category while active products still reference it",
                    "CATEGORY_IN_USE");
        }
        if (category.getStatus() != Category.CategoryStatus.INACTIVE) {
            category.setStatus(Category.CategoryStatus.INACTIVE);
            categoryRepository.save(category);
        }
    }

    private Category requireActiveCategoryForUpdate(Long categoryId) {
        Category category = categoryRepository.findByIdForUpdate(categoryId)
                .orElseThrow(() -> new ResourceNotFoundException("Category not found with id: " + categoryId));
        if (category.getStatus() != Category.CategoryStatus.ACTIVE) {
            throw new InvalidRequestException("Category is not active: " + categoryId, "INACTIVE_CATEGORY");
        }
        return category;
    }

    private boolean isDuplicateKeyViolation(Throwable ex) {
        Throwable cursor = ex;
        while (cursor != null) {
            if (cursor instanceof SQLException sqlEx) {
                if ("23000".equals(sqlEx.getSQLState()) && sqlEx.getErrorCode() == MYSQL_DUPLICATE_KEY_ERROR) {
                    return true;
                }
            }
            String message = cursor.getMessage();
            if (message != null && message.contains("Duplicate entry")) {
                return true;
            }
            cursor = cursor.getCause();
        }
        return false;
    }

    private static final class LockOrderRetryException extends RuntimeException {
    }

    private Product.ProductStatus parseProductStatus(String status) {
        try {
            return Product.ProductStatus.valueOf(status.trim().toUpperCase(Locale.ROOT));
        } catch (IllegalArgumentException ex) {
            throw new InvalidRequestException("Invalid product status: " + status, "INVALID_PRODUCT_STATUS");
        }
    }

    private Pageable buildPageable(int page, int size) {
        if (page < 0) {
            throw new InvalidRequestException("Page index must not be negative", "INVALID_PAGINATION");
        }
        if (size < 1 || size > MAX_PAGE_SIZE) {
            throw new InvalidRequestException(
                    "Page size must be between 1 and " + MAX_PAGE_SIZE, "INVALID_PAGINATION");
        }
        return PageRequest.of(page, size);
    }

    private Pageable buildSortedPageable(int page, int size, String sortBy, String sortDir) {
        Pageable base = buildPageable(page, size);
        if (sortBy == null || !ALLOWED_SORT_FIELDS.contains(sortBy)) {
            throw new InvalidRequestException("Unsupported sort field: " + sortBy, "INVALID_SORT_FIELD");
        }
        Sort.Direction direction;
        if ("desc".equalsIgnoreCase(sortDir)) {
            direction = Sort.Direction.DESC;
        } else if ("asc".equalsIgnoreCase(sortDir)) {
            direction = Sort.Direction.ASC;
        } else {
            throw new InvalidRequestException("Sort direction must be 'asc' or 'desc'", "INVALID_SORT_DIRECTION");
        }
        return PageRequest.of(base.getPageNumber(), base.getPageSize(), Sort.by(direction, sortBy));
    }

    private void validatePriceRange(BigDecimal minPrice, BigDecimal maxPrice) {
        if (minPrice != null && minPrice.compareTo(BigDecimal.ZERO) < 0) {
            throw new InvalidRequestException("Minimum price cannot be negative", "INVALID_PRICE_RANGE");
        }
        if (maxPrice != null && maxPrice.compareTo(BigDecimal.ZERO) < 0) {
            throw new InvalidRequestException("Maximum price cannot be negative", "INVALID_PRICE_RANGE");
        }
        if (minPrice != null && maxPrice != null && minPrice.compareTo(maxPrice) > 0) {
            throw new InvalidRequestException(
                    "Minimum price cannot exceed maximum price", "INVALID_PRICE_RANGE");
        }
    }

    private Page<ProductDTO> mapPageToDTO(Page<Product> productPage) {
        Map<Long, String> categoryNames = loadCategoryNames(productPage.getContent());
        return productPage.map(product -> mapToDTO(product, categoryNames.get(product.getCategoryId())));
    }

    private List<ProductDTO> mapListToDTO(List<Product> products) {
        Map<Long, String> categoryNames = loadCategoryNames(products);
        return products.stream()
                .map(product -> mapToDTO(product, categoryNames.get(product.getCategoryId())))
                .toList();
    }

    /**
     * Batch-loads category names for a page/list of products in a single query to avoid N+1 lookups.
     */
    private Map<Long, String> loadCategoryNames(List<Product> products) {
        Set<Long> categoryIds = products.stream()
                .map(Product::getCategoryId)
                .collect(Collectors.toSet());
        if (categoryIds.isEmpty()) {
            return Map.of();
        }
        return categoryRepository.findAllById(categoryIds).stream()
                .collect(Collectors.toMap(Category::getId, Category::getName));
    }

    private String trimToNull(String value) {
        if (value == null) {
            return null;
        }
        String trimmed = value.trim();
        return trimmed.isEmpty() ? null : trimmed;
    }

    private ProductDTO mapToDTO(Product product, String categoryName) {
        ProductDTO dto = new ProductDTO();
        dto.setId(product.getId());
        dto.setSku(product.getSku());
        dto.setName(product.getName());
        dto.setDescription(product.getDescription());
        dto.setCategoryId(product.getCategoryId());
        dto.setCategoryName(categoryName);
        dto.setBrand(product.getBrand());
        dto.setPrice(product.getPrice());
        dto.setDiscountPercentage(product.getDiscountPercentage());
        dto.setFinalPrice(product.getFinalPrice());
        dto.setImageUrl(product.getImageUrl());
        dto.setRating(product.getRating());
        dto.setStatus(product.getStatus().name());
        dto.setCreatedAt(product.getCreatedAt());
        return dto;
    }

    private CategoryDTO mapCategoryToDTO(Category category) {
        CategoryDTO dto = new CategoryDTO();
        dto.setId(category.getId());
        dto.setName(category.getName());
        dto.setDescription(category.getDescription());
        dto.setStatus(category.getStatus().name());
        dto.setCreatedAt(category.getCreatedAt());
        return dto;
    }
}
