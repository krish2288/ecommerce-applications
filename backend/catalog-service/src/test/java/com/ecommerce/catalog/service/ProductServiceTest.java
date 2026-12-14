package com.ecommerce.catalog.service;

import com.ecommerce.catalog.dto.CategoryDTO;
import com.ecommerce.catalog.dto.ProductDTO;
import com.ecommerce.catalog.entity.Category;
import com.ecommerce.catalog.entity.Product;
import com.ecommerce.catalog.exception.DuplicateResourceException;
import com.ecommerce.catalog.exception.InvalidRequestException;
import com.ecommerce.catalog.exception.ResourceNotFoundException;
import com.ecommerce.catalog.repository.CategoryRepository;
import com.ecommerce.catalog.repository.ProductRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.Pageable;

import java.math.BigDecimal;
import java.sql.SQLException;
import java.util.List;
import java.util.Optional;
import java.util.Set;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
@DisplayName("ProductService Unit Tests")
class ProductServiceTest {

    @Mock
    private ProductRepository productRepository;

    @Mock
    private CategoryRepository categoryRepository;

    @InjectMocks
    private ProductService productService;

    private Product testProduct;
    private Category testCategory;

    @BeforeEach
    void setUp() {
        testCategory = new Category("Electronics", "Electronic devices");
        testCategory.setId(1L);

        testProduct = new Product("ELEC-001", "Test Product", "Description", 1L,
                "Brand", new BigDecimal("100.00"), new BigDecimal("10.00"), "http://image.jpg");
        testProduct.setId(1L);
        testProduct.setRating(new BigDecimal("4.50"));
        testProduct.setStatus(Product.ProductStatus.ACTIVE);
    }

    @Test
    @DisplayName("Get Product By ID - Success")
    void getProductById_Success() {
        when(productRepository.findById(1L)).thenReturn(Optional.of(testProduct));
        when(categoryRepository.findById(1L)).thenReturn(Optional.of(testCategory));

        ProductDTO result = productService.getProductById(1L);

        assertNotNull(result);
        assertEquals("ELEC-001", result.getSku());
        assertEquals("Test Product", result.getName());
        assertEquals("Brand", result.getBrand());
        assertEquals("Electronics", result.getCategoryName());
        assertEquals(new BigDecimal("90.00"), result.getFinalPrice());
        assertEquals("ACTIVE", result.getStatus());
    }

    @Test
    @DisplayName("Get Product By ID - Not Found Throws Exception")
    void getProductById_NotFound_ThrowsException() {
        when(productRepository.findById(99L)).thenReturn(Optional.empty());

        ResourceNotFoundException exception = assertThrows(
                ResourceNotFoundException.class,
                () -> productService.getProductById(99L)
        );

        assertTrue(exception.getMessage().contains("99"));
    }

    @Test
    @DisplayName("Get All Products - Batch loads categories without N+1 queries")
    void getAllProducts_Success() {
        Page<Product> productPage = new PageImpl<>(List.of(testProduct));
        when(productRepository.findByStatus(eq(Product.ProductStatus.ACTIVE), any(Pageable.class)))
                .thenReturn(productPage);
        when(categoryRepository.findAllById(Set.of(1L))).thenReturn(List.of(testCategory));

        Page<ProductDTO> result = productService.getAllProducts(0, 10, "createdAt", "desc");

        assertNotNull(result);
        assertEquals(1, result.getContent().size());
        assertEquals("Test Product", result.getContent().get(0).getName());
        assertEquals("Electronics", result.getContent().get(0).getCategoryName());
        verify(categoryRepository).findAllById(Set.of(1L));
        verify(categoryRepository, never()).findById(any());
    }

    @Test
    @DisplayName("Get All Products - Rejects unsupported sort field and oversized page")
    void getAllProducts_InvalidPaginationOrSort_ThrowsException() {
        assertThrows(InvalidRequestException.class,
                () -> productService.getAllProducts(0, 10, "unknownField", "desc"));
        assertThrows(InvalidRequestException.class,
                () -> productService.getAllProducts(0, 500, "createdAt", "desc"));
        assertThrows(InvalidRequestException.class,
                () -> productService.getAllProducts(-1, 10, "createdAt", "desc"));
    }

    @Test
    @DisplayName("Search Products - Success and blank keyword rejection")
    void searchProducts_ValidAndBlankKeyword() {
        Page<Product> productPage = new PageImpl<>(List.of(testProduct));
        when(productRepository.searchProducts(eq("Test"), any(Pageable.class))).thenReturn(productPage);
        when(categoryRepository.findAllById(Set.of(1L))).thenReturn(List.of(testCategory));

        Page<ProductDTO> result = productService.searchProducts("  Test  ", 0, 10);
        assertEquals(1, result.getContent().size());

        assertThrows(InvalidRequestException.class,
                () -> productService.searchProducts("   ", 0, 10));
    }

    @Test
    @DisplayName("Filter Products - Rejects invalid price ranges")
    void getFilteredProducts_InvalidPriceRange_ThrowsException() {
        assertThrows(InvalidRequestException.class,
                () -> productService.getFilteredProducts(
                        null, null, new BigDecimal("100"), new BigDecimal("50"), 0, 10, "price", "asc"));
        assertThrows(InvalidRequestException.class,
                () -> productService.getFilteredProducts(
                        null, null, new BigDecimal("-1"), null, 0, 10, "price", "asc"));
    }

    @Test
    @DisplayName("Create Product - Success")
    void createProduct_Success() {
        ProductDTO.CreateRequest request = new ProductDTO.CreateRequest();
        request.setSku("NEW-001");
        request.setName("New Product");
        request.setCategoryId(1L);
        request.setPrice(new BigDecimal("50.00"));
        request.setDiscountPercentage(new BigDecimal("20.00"));

        when(productRepository.existsBySku("NEW-001")).thenReturn(false);
        when(categoryRepository.findByIdForUpdate(1L)).thenReturn(Optional.of(testCategory));
        when(productRepository.save(any(Product.class))).thenAnswer(invocation -> {
            Product p = invocation.getArgument(0);
            p.setId(2L);
            return p;
        });

        ProductDTO result = productService.createProduct(request);

        assertNotNull(result);
        assertEquals("NEW-001", result.getSku());
        assertEquals("New Product", result.getName());
        assertEquals(new BigDecimal("50.00"), result.getPrice());
        assertEquals(new BigDecimal("40.00"), result.getFinalPrice());
        assertEquals("Electronics", result.getCategoryName());

        verify(productRepository).save(any(Product.class));
    }

    @Test
    @DisplayName("Create Product - Duplicate SKU Throws Exception")
    void createProduct_DuplicateSku_ThrowsException() {
        ProductDTO.CreateRequest request = new ProductDTO.CreateRequest();
        request.setSku("ELEC-001");
        request.setName("Duplicate");
        request.setCategoryId(1L);
        request.setPrice(BigDecimal.valueOf(50));

        when(productRepository.existsBySku("ELEC-001")).thenReturn(true);

        DuplicateResourceException exception = assertThrows(
                DuplicateResourceException.class,
                () -> productService.createProduct(request)
        );

        assertEquals("DUPLICATE_SKU", exception.getErrorCode());
        verify(productRepository, never()).save(any());
    }

    @Test
    @DisplayName("Create Product - Invalid Category Reference Throws ResourceNotFoundException")
    void createProduct_InvalidCategory_ThrowsException() {
        ProductDTO.CreateRequest request = new ProductDTO.CreateRequest();
        request.setSku("NEW-002");
        request.setName("Orphan Product");
        request.setCategoryId(999L);
        request.setPrice(BigDecimal.valueOf(50));

        when(productRepository.existsBySku("NEW-002")).thenReturn(false);
        when(categoryRepository.findByIdForUpdate(999L)).thenReturn(Optional.empty());

        assertThrows(ResourceNotFoundException.class, () -> productService.createProduct(request));
        verify(productRepository, never()).save(any());
    }

    @Test
    @DisplayName("Update Product - Success with Category -> Product lock order")
    void updateProduct_Success() {
        ProductRepository.ProductLockState lockState = mock(ProductRepository.ProductLockState.class);
        when(lockState.getCategoryId()).thenReturn(1L);
        when(lockState.getStatus()).thenReturn(Product.ProductStatus.ACTIVE);
        when(productRepository.findLockStateById(1L)).thenReturn(Optional.of(lockState));
        when(categoryRepository.findByIdForUpdate(1L)).thenReturn(Optional.of(testCategory));
        when(productRepository.findByIdForUpdate(1L)).thenReturn(Optional.of(testProduct));
        when(productRepository.save(any(Product.class))).thenAnswer(invocation -> invocation.getArgument(0));

        ProductDTO.UpdateRequest request = new ProductDTO.UpdateRequest();
        request.setName("Updated Product");
        request.setPrice(new BigDecimal("150.00"));

        ProductDTO result = productService.updateProduct(1L, request);

        assertNotNull(result);
        assertEquals("Updated Product", result.getName());
        assertEquals(new BigDecimal("150.00"), result.getPrice());
        assertEquals(new BigDecimal("135.00"), result.getFinalPrice());
        verify(categoryRepository).findByIdForUpdate(1L);
        verify(productRepository).findByIdForUpdate(1L);
    }

    @Test
    @DisplayName("Update Product - Rejects activating an INACTIVE product whose category is INACTIVE")
    void updateProduct_ReactivateInInactiveCategory_ThrowsException() {
        testCategory.setStatus(Category.CategoryStatus.INACTIVE);
        testProduct.setStatus(Product.ProductStatus.INACTIVE);

        ProductRepository.ProductLockState lockState = mock(ProductRepository.ProductLockState.class);
        when(lockState.getCategoryId()).thenReturn(1L);
        when(productRepository.findLockStateById(1L)).thenReturn(Optional.of(lockState));
        when(categoryRepository.findByIdForUpdate(1L)).thenReturn(Optional.of(testCategory));
        when(productRepository.findByIdForUpdate(1L)).thenReturn(Optional.of(testProduct));

        ProductDTO.UpdateRequest request = new ProductDTO.UpdateRequest();
        request.setStatus("ACTIVE");

        InvalidRequestException ex = assertThrows(
                InvalidRequestException.class,
                () -> productService.updateProduct(1L, request));
        assertEquals("INACTIVE_CATEGORY", ex.getErrorCode());
        verify(productRepository, never()).save(any());
    }

    @Test
    @DisplayName("Update Product - Metadata edit on INACTIVE product or explicit deactivation skips category lock")
    void updateProduct_DeactivateOrEditInactive_SkipsCategoryLock() {
        when(productRepository.findByIdForUpdate(1L)).thenReturn(Optional.of(testProduct));
        when(productRepository.save(any(Product.class))).thenAnswer(invocation -> invocation.getArgument(0));
        testCategory.setStatus(Category.CategoryStatus.INACTIVE);
        when(categoryRepository.findById(1L)).thenReturn(Optional.of(testCategory));

        ProductDTO.UpdateRequest deactivateReq = new ProductDTO.UpdateRequest();
        deactivateReq.setStatus("INACTIVE");
        ProductDTO result = productService.updateProduct(1L, deactivateReq);

        assertEquals("INACTIVE", result.getStatus());
        verify(categoryRepository, never()).findByIdForUpdate(any());
    }

    @Test
    @DisplayName("Update Product - Not Found Throws Exception")
    void updateProduct_NotFound_ThrowsException() {
        when(productRepository.findLockStateById(99L)).thenReturn(Optional.empty());

        ProductDTO.UpdateRequest request = new ProductDTO.UpdateRequest();
        request.setName("Updated");

        assertThrows(ResourceNotFoundException.class,
                () -> productService.updateProduct(99L, request));
    }

    @Test
    @DisplayName("Delete Product - Soft Delete Sets Status INACTIVE")
    void deleteProduct_Success() {
        when(productRepository.findByIdForUpdate(1L)).thenReturn(Optional.of(testProduct));
        when(productRepository.save(any(Product.class))).thenAnswer(invocation -> invocation.getArgument(0));

        productService.deleteProduct(1L);

        assertEquals(Product.ProductStatus.INACTIVE, testProduct.getStatus());
        verify(productRepository).save(testProduct);
    }

    @Test
    @DisplayName("Delete Product - Not Found Throws Exception")
    void deleteProduct_NotFound_ThrowsException() {
        when(productRepository.findByIdForUpdate(99L)).thenReturn(Optional.empty());

        assertThrows(ResourceNotFoundException.class,
                () -> productService.deleteProduct(99L));
    }

    @Test
    @DisplayName("Get All Categories - Success")
    void getAllCategories_Success() {
        when(categoryRepository.findByStatus(Category.CategoryStatus.ACTIVE))
                .thenReturn(List.of(testCategory));

        List<CategoryDTO> result = productService.getAllCategories();

        assertNotNull(result);
        assertEquals(1, result.size());
        assertEquals("Electronics", result.get(0).getName());
    }

    @Test
    @DisplayName("Create Category - Success and Duplicate Name Rejection")
    void createCategory_SuccessAndDuplicate() {
        CategoryDTO.CreateRequest request = new CategoryDTO.CreateRequest();
        request.setName("Clothing");
        request.setDescription("Fashion items");

        when(categoryRepository.existsByNameIgnoreCase("Clothing")).thenReturn(false);
        when(categoryRepository.save(any(Category.class))).thenAnswer(invocation -> {
            Category c = invocation.getArgument(0);
            c.setId(2L);
            return c;
        });

        CategoryDTO result = productService.createCategory(request);
        assertNotNull(result);
        assertEquals("Clothing", result.getName());

        when(categoryRepository.existsByNameIgnoreCase("Clothing")).thenReturn(true);
        assertThrows(DuplicateResourceException.class, () -> productService.createCategory(request));
    }

    @Test
    @DisplayName("Create Category - Concurrent Duplicate Key Translates to DUPLICATE_CATEGORY")
    void createCategory_ConcurrentDuplicateKey_TranslatesToDuplicateCategory() {
        CategoryDTO.CreateRequest request = new CategoryDTO.CreateRequest();
        request.setName("Clothing");

        when(categoryRepository.existsByNameIgnoreCase("Clothing")).thenReturn(false);
        when(categoryRepository.save(any(Category.class)))
                .thenThrow(new DataIntegrityViolationException(
                        "Duplicate entry",
                        new SQLException("Duplicate entry 'Clothing' for key 'categories.name'", "23000", 1062)));

        DuplicateResourceException ex = assertThrows(
                DuplicateResourceException.class,
                () -> productService.createCategory(request));
        assertEquals("DUPLICATE_CATEGORY", ex.getErrorCode());
    }

    @Test
    @DisplayName("Update Category - Rejects Ordinary Update on INACTIVE Category")
    void updateCategory_InactiveCategory_RejectsWithInactiveCategory() {
        testCategory.setStatus(Category.CategoryStatus.INACTIVE);
        when(categoryRepository.findByIdForUpdate(1L)).thenReturn(Optional.of(testCategory));

        CategoryDTO.CreateRequest request = new CategoryDTO.CreateRequest();
        request.setName("Updated Name");

        InvalidRequestException ex = assertThrows(
                InvalidRequestException.class,
                () -> productService.updateCategory(1L, request));
        assertEquals("INACTIVE_CATEGORY", ex.getErrorCode());
        verify(categoryRepository, never()).save(any());
    }

    @Test
    @DisplayName("Delete Category - Soft Delete When Unused and Rejection When Active Products Exist")
    void deleteCategory_SuccessAndInUseRejection() {
        when(categoryRepository.findByIdForUpdate(1L)).thenReturn(Optional.of(testCategory));
        when(productRepository.findByCategoryIdAndStatusForUpdate(
                eq(1L), eq(Product.ProductStatus.ACTIVE), any(Pageable.class)))
                .thenReturn(List.of(testProduct));

        InvalidRequestException inUseEx = assertThrows(
                InvalidRequestException.class,
                () -> productService.deleteCategory(1L));
        assertEquals("CATEGORY_IN_USE", inUseEx.getErrorCode());

        when(productRepository.findByCategoryIdAndStatusForUpdate(
                eq(1L), eq(Product.ProductStatus.ACTIVE), any(Pageable.class)))
                .thenReturn(List.of());
        when(categoryRepository.save(any(Category.class))).thenAnswer(invocation -> invocation.getArgument(0));

        productService.deleteCategory(1L);
        assertEquals(Category.CategoryStatus.INACTIVE, testCategory.getStatus());
    }

    @Test
    @DisplayName("Delete Category - Not Found Throws Exception")
    void deleteCategory_NotFound_ThrowsException() {
        when(categoryRepository.findByIdForUpdate(99L)).thenReturn(Optional.empty());

        assertThrows(ResourceNotFoundException.class,
                () -> productService.deleteCategory(99L));
    }

    @Test
    @DisplayName("Pagination & Sorting - Reuses Bounds Validation and Preserves Error Codes")
    void paginationAndSortingValidation_preservesBoundsAndSortErrorCodes() {
        InvalidRequestException negPage = assertThrows(InvalidRequestException.class,
                () -> productService.getAllProducts(-1, 10, "price", "asc"));
        assertEquals("INVALID_PAGINATION", negPage.getErrorCode());

        InvalidRequestException oversized = assertThrows(InvalidRequestException.class,
                () -> productService.getAllProducts(0, 101, "price", "asc"));
        assertEquals("INVALID_PAGINATION", oversized.getErrorCode());

        InvalidRequestException badField = assertThrows(InvalidRequestException.class,
                () -> productService.getAllProducts(0, 10, "unknownField", "asc"));
        assertEquals("INVALID_SORT_FIELD", badField.getErrorCode());

        InvalidRequestException badDir = assertThrows(InvalidRequestException.class,
                () -> productService.getAllProducts(0, 10, "price", "sideways"));
        assertEquals("INVALID_SORT_DIRECTION", badDir.getErrorCode());

        when(productRepository.findByStatus(eq(Product.ProductStatus.ACTIVE), any(Pageable.class)))
                .thenReturn(new PageImpl<>(List.of(testProduct)));
        when(categoryRepository.findAllById(Set.of(1L))).thenReturn(List.of(testCategory));

        Page<ProductDTO> sorted = productService.getAllProducts(1, 5, "price", "desc");
        assertEquals(1, sorted.getContent().size());
        verify(productRepository).findByStatus(eq(Product.ProductStatus.ACTIVE), argThat(pageable ->
                pageable.getPageNumber() == 1
                        && pageable.getPageSize() == 5
                        && pageable.getSort().getOrderFor("price") != null
                        && pageable.getSort().getOrderFor("price").isDescending()));
    }
}
