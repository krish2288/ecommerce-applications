package com.ecommerce.order.service;

import com.ecommerce.order.client.CatalogClient;
import com.ecommerce.order.client.InventoryClient;
import com.ecommerce.order.client.PaymentClient;
import com.ecommerce.order.dto.CartDTO;
import com.ecommerce.order.dto.CatalogProductResponse;
import com.ecommerce.order.dto.InternalPaymentSummaryResponse;
import com.ecommerce.order.dto.OrderDTO;
import com.ecommerce.order.entity.Cart;
import com.ecommerce.order.entity.CartItem;
import com.ecommerce.order.entity.Order;
import com.ecommerce.order.entity.OrderItem;
import com.ecommerce.order.event.OrderEventProducer;
import com.ecommerce.order.exception.InsufficientInventoryException;
import com.ecommerce.order.exception.InvalidRequestException;
import com.ecommerce.order.exception.OrderStateException;
import com.ecommerce.order.exception.ResourceNotFoundException;
import com.ecommerce.order.exception.ServiceUnavailableException;
import com.ecommerce.order.repository.CartRepository;
import com.ecommerce.order.repository.OrderItemRepository;
import com.ecommerce.order.repository.OrderRepository;
import com.ecommerce.order.security.AuthenticatedUser;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.transaction.PlatformTransactionManager;

import org.springframework.dao.DataIntegrityViolationException;

import java.math.BigDecimal;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicLong;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class OrderServiceTest {

    @Mock
    private OrderRepository orderRepository;
    @Mock
    private OrderItemRepository orderItemRepository;
    @Mock
    private CartRepository cartRepository;
    @Mock
    private CatalogClient catalogClient;
    @Mock
    private InventoryClient inventoryClient;
    @Mock
    private OrderEventProducer orderEventProducer;
    @Mock
    private PlatformTransactionManager transactionManager;

    private OrderService orderService;

    private final AuthenticatedUser customerUser = new AuthenticatedUser(10L, "customer@example.com", "CUSTOMER");
    private final AuthenticatedUser otherUser = new AuthenticatedUser(20L, "other@example.com", "CUSTOMER");
    private final AuthenticatedUser adminUser = new AuthenticatedUser(1L, "admin@example.com", "ADMIN");

    @BeforeEach
    void setUp() {
        orderService = new OrderService(
                orderRepository,
                orderItemRepository,
                cartRepository,
                catalogClient,
                inventoryClient,
                orderEventProducer,
                transactionManager
        );
        lenient().when(orderRepository.saveAndFlush(any(Order.class))).thenAnswer(inv -> {
            Order o = inv.getArgument(0);
            if (o.getId() == null) {
                o.setId(100L);
            }
            return o;
        });
        lenient().when(orderRepository.save(any(Order.class))).thenAnswer(inv -> inv.getArgument(0));
        lenient().when(cartRepository.saveAndFlush(any(Cart.class))).thenAnswer(inv -> inv.getArgument(0));
        lenient().when(cartRepository.findByCustomerIdForUpdate(anyLong()))
                .thenAnswer(inv -> cartRepository.findByCustomerId(inv.getArgument(0)));
    }

    @Test
    void addToCart_usesAuthoritativeCatalogPriceAndChecksAvailability() {
        CatalogProductResponse product = activeProduct(1L, "SKU-1", "Wireless Headphones", "149.99");
        when(cartRepository.findByCustomerId(10L)).thenReturn(Optional.empty());
        when(catalogClient.getProductById(1L)).thenReturn(product);
        when(inventoryClient.checkAvailability(1L, 2)).thenReturn(true);
        when(cartRepository.saveAndFlush(any(Cart.class))).thenAnswer(inv -> inv.getArgument(0));

        CartDTO.AddItemRequest req = new CartDTO.AddItemRequest();
        req.setProductId(1L);
        req.setQuantity(2);

        CartDTO result = orderService.addToCart(10L, req);

        assertThat(result.getCustomerId()).isEqualTo(10L);
        assertThat(result.getItems()).hasSize(1);
        assertThat(result.getItems().get(0).getUnitPrice()).isEqualByComparingTo("149.99");
        assertThat(result.getSubtotal()).isEqualByComparingTo("299.98");
        assertThat(result.getTotalItems()).isEqualTo(2);
    }

    @Test
    void addToCart_rejectsInactiveProduct() {
        CatalogProductResponse inactive = activeProduct(1L, "SKU-1", "Discontinued Item", "49.99");
        inactive.setStatus("INACTIVE");
        when(cartRepository.findByCustomerId(10L)).thenReturn(Optional.empty());
        when(catalogClient.getProductById(1L)).thenReturn(inactive);

        CartDTO.AddItemRequest req = new CartDTO.AddItemRequest();
        req.setProductId(1L);
        req.setQuantity(1);

        assertThatThrownBy(() -> orderService.addToCart(10L, req))
                .isInstanceOf(InvalidRequestException.class)
                .hasMessageContaining("not active");
        verify(cartRepository, never()).save(any());
    }

    @Test
    void createOrder_consolidatesDuplicateProductsAndAppliesServerTotalsWithFreeShipping() {
        CatalogProductResponse p1 = activeProduct(1L, "SKU-1", "Laptop Stand", "1200.00");
        when(catalogClient.getProductById(1L)).thenReturn(p1);
        when(inventoryClient.checkAvailability(1L, 2)).thenReturn(true);

        OrderDTO.OrderItemRequest lineA = new OrderDTO.OrderItemRequest();
        lineA.setProductId(1L);
        lineA.setQuantity(1);
        OrderDTO.OrderItemRequest lineB = new OrderDTO.OrderItemRequest();
        lineB.setProductId(1L);
        lineB.setQuantity(1);

        OrderDTO.CreateOrderRequest req = new OrderDTO.CreateOrderRequest();
        req.setShippingAddress("221B Baker Street");
        req.setItems(List.of(lineA, lineB));

        OrderDTO created = orderService.createOrder(10L, req, "idem-1");

        // 2 * 1200.00 = 2400.00 (>= 1999 threshold -> free shipping), tax-inclusive 18% GST = 2400 * 18 / 118 = 366.10, final = 2400.00
        assertThat(created.getItems()).hasSize(1);
        assertThat(created.getItems().get(0).getQuantity()).isEqualTo(2);
        assertThat(created.getTotalAmount()).isEqualByComparingTo("2400.00");
        assertThat(created.getTaxAmount()).isEqualByComparingTo("366.10");
        assertThat(created.getShippingAmount()).isEqualByComparingTo("0.00");
        assertThat(created.getFinalAmount()).isEqualByComparingTo("2400.00");
        assertThat(created.getCurrency()).isEqualTo("INR");
        assertThat(created.getOrderStatus()).isEqualTo(Order.OrderStatus.PENDING);
        assertThat(created.getInventoryStatus()).isEqualTo(Order.InventoryStatus.PENDING);

        verify(orderEventProducer, times(1)).publishOrderCreated(any(Order.class));
    }

    @Test
    void createOrder_fromCartClearsCartAndChargesShippingBelowThreshold() {
        Cart cart = new Cart();
        cart.setCustomerId(10L);
        CartItem ci = new CartItem();
        ci.setProductId(2L);
        ci.setProductName("USB-C Cable");
        ci.setUnitPrice(new BigDecimal("19.99"));
        ci.setQuantity(2);
        cart.addItem(ci);

        CatalogProductResponse p2 = activeProduct(2L, "SKU-2", "USB-C Cable", "20.00");
        when(cartRepository.findByCustomerId(10L)).thenReturn(Optional.of(cart));
        when(catalogClient.getProductById(2L)).thenReturn(p2);
        when(inventoryClient.checkAvailability(2L, 2)).thenReturn(true);

        OrderDTO.CreateOrderRequest req = new OrderDTO.CreateOrderRequest();
        req.setShippingAddress("742 Evergreen Terrace");

        OrderDTO created = orderService.createOrder(10L, req, null);

        // Authoritative catalog price (20.00 * 2 = 40.00) + INR shipping 99.00 = 139.00; included 18% GST = (40 + 99) * 18 / 118 = 21.20
        assertThat(created.getTotalAmount()).isEqualByComparingTo("40.00");
        assertThat(created.getTaxAmount()).isEqualByComparingTo("21.20");
        assertThat(created.getShippingAmount()).isEqualByComparingTo("99.00");
        assertThat(created.getFinalAmount()).isEqualByComparingTo("139.00");
        assertThat(created.getCurrency()).isEqualTo("INR");
        assertThat(cart.getItems()).isEmpty();
    }

    @Test
    void createOrder_freeShippingAtInrThresholdAndRejectsMixedCurrencyCart() {
        OrderDTO.OrderItemRequest freeShipLine = new OrderDTO.OrderItemRequest();
        freeShipLine.setProductId(5L);
        freeShipLine.setQuantity(1);
        OrderDTO.CreateOrderRequest directReq = new OrderDTO.CreateOrderRequest();
        directReq.setShippingAddress("MG Road, Bengaluru");
        directReq.setItems(List.of(freeShipLine));

        CatalogProductResponse freeShipProd = activeProduct(5L, "HK-001", "Cookware Set", "1999.00");
        when(catalogClient.getProductById(5L)).thenReturn(freeShipProd);
        when(inventoryClient.checkAvailability(5L, 1)).thenReturn(true);

        OrderDTO freeOrder = orderService.createOrder(10L, directReq, null);
        assertThat(freeOrder.getShippingAmount()).isEqualByComparingTo("0.00");
        assertThat(freeOrder.getCurrency()).isEqualTo("INR");

        Cart legacyCart = new Cart();
        legacyCart.setCustomerId(10L);
        legacyCart.setCurrency("USD");
        CartItem usdItem = new CartItem();
        usdItem.setProductId(2L);
        usdItem.setUnitPrice(new BigDecimal("20.00"));
        usdItem.setQuantity(1);
        legacyCart.addItem(usdItem);
        when(cartRepository.findByCustomerId(10L)).thenReturn(Optional.of(legacyCart));

        OrderDTO.CreateOrderRequest cartReq = new OrderDTO.CreateOrderRequest();
        cartReq.setShippingAddress("MG Road, Bengaluru");
        assertThatThrownBy(() -> orderService.createOrder(10L, cartReq, null))
                .isInstanceOf(OrderStateException.class)
                .extracting(ex -> ((OrderStateException) ex).getErrorCode())
                .isEqualTo("CURRENCY_MISMATCH");

        Order inrOrder = sampleOrder(55L, 10L, Order.OrderStatus.PENDING, Order.InventoryStatus.RESERVED);
        inrOrder.setCurrency("INR");
        when(orderRepository.findByIdForUpdate(55L)).thenReturn(Optional.of(inrOrder));
        assertThatThrownBy(() -> orderService.acquirePaymentClaim(55L, 10L, "TXN-USD", new BigDecimal("118.00"), "USD"))
                .isInstanceOf(OrderStateException.class)
                .extracting(ex -> ((OrderStateException) ex).getErrorCode())
                .isEqualTo("CURRENCY_MISMATCH");
    }

    @Test
    void createOrder_idempotentReplayReturnsExistingOrderAndRejectsPayloadConflict() {
        OrderDTO.OrderItemRequest line = new OrderDTO.OrderItemRequest();
        line.setProductId(1L);
        line.setQuantity(1);
        OrderDTO.CreateOrderRequest req = new OrderDTO.CreateOrderRequest();
        req.setShippingAddress("10 Downing Street");
        req.setItems(List.of(line));

        CatalogProductResponse p1 = activeProduct(1L, "SKU-1", "Keyboard", "80.00");
        when(catalogClient.getProductById(1L)).thenReturn(p1);
        when(inventoryClient.checkAvailability(1L, 1)).thenReturn(true);

        ArgumentCaptor<Order> orderCaptor = ArgumentCaptor.forClass(Order.class);
        orderService.createOrder(10L, req, "key-abc");
        verify(orderRepository).saveAndFlush(orderCaptor.capture());
        Order persisted = orderCaptor.getValue();

        when(orderRepository.findByCustomerIdAndIdempotencyKey(10L, "key-abc")).thenReturn(Optional.of(persisted));

        OrderDTO replay = orderService.createOrder(10L, req, "key-abc");
        assertThat(replay.getOrderNumber()).isEqualTo(persisted.getOrderNumber());
        verify(orderEventProducer, times(1)).publishOrderCreated(any(Order.class));

        // Different address with same idempotency key must fail with 409 conflict
        OrderDTO.CreateOrderRequest changedReq = new OrderDTO.CreateOrderRequest();
        changedReq.setShippingAddress("Different Address");
        changedReq.setItems(List.of(line));

        assertThatThrownBy(() -> orderService.createOrder(10L, changedReq, "key-abc"))
                .isInstanceOf(OrderStateException.class)
                .hasMessageContaining("different order payload");
    }

    @Test
    void createOrder_cartCheckoutIdempotentReplayWorksAfterCartCleared() {
        Cart cart = new Cart();
        cart.setCustomerId(10L);
        CartItem ci = new CartItem();
        ci.setProductId(2L);
        ci.setProductName("USB-C Cable");
        ci.setUnitPrice(new BigDecimal("20.00"));
        ci.setQuantity(2);
        cart.addItem(ci);

        CatalogProductResponse p2 = activeProduct(2L, "SKU-2", "USB-C Cable", "20.00");
        when(cartRepository.findByCustomerId(10L)).thenReturn(Optional.of(cart));
        when(catalogClient.getProductById(2L)).thenReturn(p2);
        when(inventoryClient.checkAvailability(2L, 2)).thenReturn(true);

        OrderDTO.CreateOrderRequest req = new OrderDTO.CreateOrderRequest();
        req.setShippingAddress("742 Evergreen Terrace");

        ArgumentCaptor<Order> orderCaptor = ArgumentCaptor.forClass(Order.class);
        OrderDTO created = orderService.createOrder(10L, req, "cart-idem-1");
        verify(orderRepository).saveAndFlush(orderCaptor.capture());
        Order persisted = orderCaptor.getValue();

        // Cart is now empty after checkout; replay with same key & address still succeeds
        when(orderRepository.findByCustomerIdAndIdempotencyKey(10L, "cart-idem-1"))
                .thenReturn(Optional.of(persisted));
        OrderDTO replay = orderService.createOrder(10L, req, "cart-idem-1");
        assertThat(replay.getOrderNumber()).isEqualTo(created.getOrderNumber());
        verify(orderEventProducer, times(1)).publishOrderCreated(any(Order.class));

        // Different address with same key & empty cart still throws conflict
        OrderDTO.CreateOrderRequest conflictReq = new OrderDTO.CreateOrderRequest();
        conflictReq.setShippingAddress("999 Other Street");
        assertThatThrownBy(() -> orderService.createOrder(10L, conflictReq, "cart-idem-1"))
                .isInstanceOf(OrderStateException.class)
                .hasMessageContaining("different order payload");
    }

    @Test
    void createOrder_throwsInsufficientInventoryWhenStockCheckFails() {
        CatalogProductResponse p1 = activeProduct(1L, "SKU-1", "Sold Out Monitor", "300.00");
        when(catalogClient.getProductById(1L)).thenReturn(p1);
        when(inventoryClient.checkAvailability(1L, 5)).thenReturn(false);

        OrderDTO.OrderItemRequest line = new OrderDTO.OrderItemRequest();
        line.setProductId(1L);
        line.setQuantity(5);
        OrderDTO.CreateOrderRequest req = new OrderDTO.CreateOrderRequest();
        req.setShippingAddress("123 Main St");
        req.setItems(List.of(line));

        assertThatThrownBy(() -> orderService.createOrder(10L, req, null))
                .isInstanceOf(InsufficientInventoryException.class);
        verify(orderRepository, never()).saveAndFlush(any());
        verify(orderEventProducer, never()).publishOrderCreated(any());
    }

    @Test
    void createOrder_recordsRecoverableFailureMarkerWhenKafkaPublishFails() {
        CatalogProductResponse p1 = activeProduct(1L, "SKU-1", "Mouse", "25.00");
        when(catalogClient.getProductById(1L)).thenReturn(p1);
        when(inventoryClient.checkAvailability(1L, 1)).thenReturn(true);
        doThrow(new ServiceUnavailableException("Broker down", "EVENT_PUBLISH_FAILED"))
                .when(orderEventProducer).publishOrderCreated(any(Order.class));

        Order orderStub = new Order();
        orderStub.setId(100L);
        when(orderRepository.findByIdForUpdate(100L)).thenReturn(Optional.of(orderStub));

        OrderDTO.OrderItemRequest line = new OrderDTO.OrderItemRequest();
        line.setProductId(1L);
        line.setQuantity(1);
        OrderDTO.CreateOrderRequest req = new OrderDTO.CreateOrderRequest();
        req.setShippingAddress("123 Main St");
        req.setItems(List.of(line));

        assertThatThrownBy(() -> orderService.createOrder(10L, req, "retry-key"))
                .isInstanceOf(ServiceUnavailableException.class);
        assertThat(orderStub.getFailureReason()).contains("Event broker unavailable");
    }

    @Test
    void createOrder_appliesProductSpecificGstSlabsCompositeShippingAndNoDoubleGst() {
        // 1. Printed Book (0% GST + composite 0% shipping) -> total 711 + 99 = 810, included GST = 0.00
        CatalogProductResponse book = activeProduct(16L, "BK-001", "Readable Code Workbook", "711.00");
        book.setCategoryId(4L);
        book.setCategoryName("Books");
        when(catalogClient.getProductById(16L)).thenReturn(book);
        when(inventoryClient.checkAvailability(16L, 1)).thenReturn(true);

        OrderDTO.OrderItemRequest bookLine = new OrderDTO.OrderItemRequest();
        bookLine.setProductId(16L);
        bookLine.setQuantity(1);
        OrderDTO.CreateOrderRequest bookReq = new OrderDTO.CreateOrderRequest();
        bookReq.setShippingAddress("Indiranagar, Bengaluru");
        bookReq.setItems(List.of(bookLine));
        OrderDTO bookOrder = orderService.createOrder(10L, bookReq, null);
        assertThat(bookOrder.getTaxAmount()).isEqualByComparingTo("0.00");
        assertThat(bookOrder.getShippingAmount()).isEqualByComparingTo("99.00");
        assertThat(bookOrder.getFinalAmount()).isEqualByComparingTo("810.00");

        // 2. Stainless steel cookware (HK-001, 5% GST) -> 4792 * 5 / 105 = 228.19, final = 4792.00
        CatalogProductResponse cookware = activeProduct(11L, "HK-001", "Cookware Set", "4792.00");
        cookware.setCategoryId(3L);
        when(catalogClient.getProductById(11L)).thenReturn(cookware);
        when(inventoryClient.checkAvailability(11L, 1)).thenReturn(true);
        OrderDTO.OrderItemRequest hkLine = new OrderDTO.OrderItemRequest();
        hkLine.setProductId(11L);
        hkLine.setQuantity(1);
        OrderDTO.CreateOrderRequest hkReq = new OrderDTO.CreateOrderRequest();
        hkReq.setShippingAddress("Indiranagar, Bengaluru");
        hkReq.setItems(List.of(hkLine));
        OrderDTO hkOrder = orderService.createOrder(10L, hkReq, null);
        assertThat(hkOrder.getTaxAmount()).isEqualByComparingTo("228.19");
        assertThat(hkOrder.getShippingAmount()).isEqualByComparingTo("0.00");
        assertThat(hkOrder.getFinalAmount()).isEqualByComparingTo("4792.00");

        // 3. Mixed 0% book (711.00) + 18% exercise mat (SPT-001, 999.00) + 99.00 shipping
        // Shipping proportionally allocated: 41.16 to 0% book (0 tax), 57.84 to 18% mat -> (999 + 57.84) * 18 / 118 = 161.21
        CatalogProductResponse mat = activeProduct(21L, "SPT-001", "Yoga Mat Premium", "999.00");
        mat.setCategoryId(5L);
        when(catalogClient.getProductById(21L)).thenReturn(mat);
        when(inventoryClient.checkAvailability(21L, 1)).thenReturn(true);
        OrderDTO.OrderItemRequest matLine = new OrderDTO.OrderItemRequest();
        matLine.setProductId(21L);
        matLine.setQuantity(1);
        OrderDTO.CreateOrderRequest mixedReq = new OrderDTO.CreateOrderRequest();
        mixedReq.setShippingAddress("Indiranagar, Bengaluru");
        mixedReq.setItems(List.of(bookLine, matLine));
        OrderDTO mixedOrder = orderService.createOrder(10L, mixedReq, null);
        assertThat(mixedOrder.getTotalAmount()).isEqualByComparingTo("1710.00");
        assertThat(mixedOrder.getShippingAmount()).isEqualByComparingTo("99.00");
        assertThat(mixedOrder.getTaxAmount()).isEqualByComparingTo("161.21");
        assertThat(mixedOrder.getFinalAmount()).isEqualByComparingTo("1809.00");

        // 4. Direct classification threshold check across apparel, toys, and custom categories
        assertThat(OrderService.resolveItemGstRatePercent("CLO-002", 2L, "Clothing", new BigDecimal("2511.00"))).isEqualTo(5);
        assertThat(OrderService.resolveItemGstRatePercent("CLO-005", 2L, "Clothing", new BigDecimal("3992.00"))).isEqualTo(18);
        assertThat(OrderService.resolveItemGstRatePercent("TOY-001", 7L, "Toys", new BigDecimal("1161.00"))).isEqualTo(5);
        assertThat(OrderService.resolveItemGstRatePercent("TOY-002", 7L, "Toys", new BigDecimal("1521.00"))).isEqualTo(18);
        assertThat(OrderService.resolveItemGstRatePercent("CUSTOM-1", 4L, "Books", new BigDecimal("500.00"))).isEqualTo(0);
        assertThat(OrderService.resolveItemGstRatePercent("CUSTOM-2", 2L, "Clothing", new BigDecimal("2625.00"))).isEqualTo(5);
        assertThat(OrderService.resolveItemGstRatePercent("CUSTOM-3", 2L, "Clothing", new BigDecimal("2625.01"))).isEqualTo(18);
    }

    @Test
    void updateCartItem_rejectsLegacyUsdCartAndPreservesUsdIdempotentOrderRecovery() {
        Cart usdCart = new Cart();
        usdCart.setCustomerId(10L);
        usdCart.setCurrency("USD");
        CartItem usdLine = new CartItem();
        usdLine.setProductId(1L);
        usdLine.setUnitPrice(new BigDecimal("134.99"));
        usdLine.setQuantity(1);
        usdCart.addItem(usdLine);
        when(cartRepository.findByCustomerId(10L)).thenReturn(Optional.of(usdCart));
        when(catalogClient.getProductById(1L)).thenReturn(activeProduct(1L, "ELEC-001", "Headphones", "6291.00"));
        when(inventoryClient.checkAvailability(1L, 2)).thenReturn(true);

        assertThatThrownBy(() -> orderService.updateCartItem(10L, 1L, 2))
                .isInstanceOf(OrderStateException.class)
                .extracting(ex -> ((OrderStateException) ex).getErrorCode())
                .isEqualTo("CURRENCY_MISMATCH");

        // Pre-V7 USD order with failed Kafka dispatch marker recovers cleanly on exact idempotent retry
        Order legacyOrder = sampleOrder(88L, 10L, Order.OrderStatus.PENDING, Order.InventoryStatus.PENDING);
        legacyOrder.setCurrency("USD");
        legacyOrder.setFailureReason("Event broker unavailable");
        when(orderRepository.findByCustomerIdAndIdempotencyKey(10L, "legacy-ord-key"))
                .thenReturn(Optional.of(legacyOrder));
        when(orderRepository.findByIdForUpdate(88L)).thenReturn(Optional.of(legacyOrder));

        OrderDTO.OrderItemRequest itemReq = new OrderDTO.OrderItemRequest();
        itemReq.setProductId(1L);
        itemReq.setQuantity(2);
        OrderDTO.CreateOrderRequest req = new OrderDTO.CreateOrderRequest();
        req.setShippingAddress("221B Baker Street");
        req.setItems(List.of(itemReq));

        OrderDTO recovered = orderService.createOrder(10L, req, "legacy-ord-key");
        assertThat(recovered.getCurrency()).isEqualTo("USD");
        assertThat(recovered.getFinalAmount()).isEqualByComparingTo("118.00");
        assertThat(recovered.getFailureReason()).isNull();

        // Cart-based legacy USD idempotent replay also succeeds when matching non-empty USD cart remains
        CartItem usdCartReplayItem = new CartItem();
        usdCartReplayItem.setProductId(1L);
        usdCartReplayItem.setUnitPrice(new BigDecimal("50.00"));
        usdCartReplayItem.setQuantity(2);
        Cart replayUsdCart = new Cart();
        replayUsdCart.setCustomerId(10L);
        replayUsdCart.setCurrency("USD");
        replayUsdCart.addItem(usdCartReplayItem);
        when(cartRepository.findByCustomerId(10L)).thenReturn(Optional.of(replayUsdCart));

        OrderDTO.CreateOrderRequest cartReplayReq = new OrderDTO.CreateOrderRequest();
        cartReplayReq.setShippingAddress("221B Baker Street");
        OrderDTO cartRecovered = orderService.createOrder(10L, cartReplayReq, "legacy-ord-key");
        assertThat(cartRecovered.getCurrency()).isEqualTo("USD");
        assertThat(cartRecovered.getFinalAmount()).isEqualByComparingTo("118.00");
    }

    @Test
    void getAndCancelOrder_enforceOwnershipAndStateMachine() {
        Order order = sampleOrder(100L, 10L, Order.OrderStatus.PENDING, Order.InventoryStatus.RESERVED);
        when(orderRepository.findWithItemsById(100L)).thenReturn(Optional.of(order));
        when(orderRepository.findByIdForUpdate(100L)).thenReturn(Optional.of(order));

        // Another customer cannot read or cancel
        assertThatThrownBy(() -> orderService.getOrderById(100L, otherUser))
                .isInstanceOf(AccessDeniedException.class);
        assertThatThrownBy(() -> orderService.cancelOrder(100L, otherUser))
                .isInstanceOf(AccessDeniedException.class);

        // Admin can read
        assertThat(orderService.getOrderById(100L, adminUser).getOrderNumber()).isEqualTo("ORD-100");

        // Owner can cancel unpaid PENDING order -> enqueues release without marking RELEASED prematurely
        OrderDTO cancelled = orderService.cancelOrder(100L, customerUser);
        assertThat(cancelled.getOrderStatus()).isEqualTo(Order.OrderStatus.CANCELLED);
        assertThat(cancelled.getInventoryStatus()).isEqualTo(Order.InventoryStatus.RESERVED);
        verify(orderEventProducer, times(1)).publishOrderCancelled(100L, "ORD-100", 10L, 1L, 2);

        // Cancelling an already CANCELLED order is idempotent and does not publish duplicate releases
        OrderDTO idempotentCancel = orderService.cancelOrder(100L, customerUser);
        assertThat(idempotentCancel.getOrderStatus()).isEqualTo(Order.OrderStatus.CANCELLED);
        verify(orderEventProducer, times(1)).publishOrderCancelled(100L, "ORD-100", 10L, 1L, 2);

        // Authoritative INVENTORY_RELEASED transitions order item and order inventoryStatus to RELEASED
        orderService.handleInventoryReleased(100L, 1L);
        assertThat(orderService.getOrderById(100L, customerUser).getInventoryStatus())
                .isEqualTo(Order.InventoryStatus.RELEASED);

        // Duplicate INVENTORY_RELEASED and payment claim on CANCELLED order are safe/rejected
        orderService.handleInventoryReleased(100L, 1L);
        assertThatThrownBy(() -> orderService.acquirePaymentClaim(100L, 10L, "TXN-CANCELLED", new BigDecimal("118.00")))
                .isInstanceOf(OrderStateException.class);
    }

    @Test
    void cancellationProtection_blocksPaidActiveUnknownAndConsumedOrdersAcrossCustomerAndAdmin() {
        Order activeClaimOrder = sampleOrder(201L, 10L, Order.OrderStatus.PENDING, Order.InventoryStatus.RESERVED);
        activeClaimOrder.setPaymentClaimStatus(Order.PaymentClaimStatus.ACTIVE);
        activeClaimOrder.setPaymentClaimAttemptId("TXN-ACTIVE-1");
        when(orderRepository.findByIdForUpdate(201L)).thenReturn(Optional.of(activeClaimOrder));

        assertThatThrownBy(() -> orderService.cancelOrder(201L, customerUser))
                .isInstanceOf(OrderStateException.class)
                .hasMessageContaining("payment attempt is active");
        assertThatThrownBy(() -> orderService.cancelOrder(201L, adminUser))
                .isInstanceOf(OrderStateException.class);
        assertThatThrownBy(() -> orderService.updateOrderStatus(201L, Order.OrderStatus.CANCELLED))
                .isInstanceOf(OrderStateException.class);

        Order unknownOrder = sampleOrder(202L, 10L, Order.OrderStatus.PENDING, Order.InventoryStatus.RESERVED);
        unknownOrder.setPaymentClaimStatus(Order.PaymentClaimStatus.UNKNOWN);
        unknownOrder.setPaymentClaimAttemptId("TXN-UNK-1");
        when(orderRepository.findByIdForUpdate(202L)).thenReturn(Optional.of(unknownOrder));

        assertThatThrownBy(() -> orderService.cancelOrder(202L, customerUser))
                .isInstanceOf(OrderStateException.class)
                .hasMessageContaining("outcome is unconfirmed");

        Order paidOrder = sampleOrder(203L, 10L, Order.OrderStatus.CONFIRMED, Order.InventoryStatus.RESERVED);
        paidOrder.setPaymentStatus(Order.PaymentStatus.COMPLETED);
        paidOrder.setPaymentClaimStatus(Order.PaymentClaimStatus.COMPLETED);
        when(orderRepository.findByIdForUpdate(203L)).thenReturn(Optional.of(paidOrder));

        assertThatThrownBy(() -> orderService.cancelOrder(203L, customerUser))
                .isInstanceOf(OrderStateException.class)
                .hasMessageContaining("Paid orders cannot be cancelled");
        assertThatThrownBy(() -> orderService.updateOrderStatus(203L, Order.OrderStatus.CANCELLED))
                .isInstanceOf(OrderStateException.class)
                .hasMessageContaining("Paid orders cannot be cancelled");

        verify(orderEventProducer, never()).publishOrderCancelled(anyLong(), any(), anyLong(), anyLong(), anyInt());
    }

    @Test
    void acquirePaymentClaim_enforcesEligibilityOwnershipIdempotencyAndConflict() {
        Order order = sampleOrder(301L, 10L, Order.OrderStatus.PENDING, Order.InventoryStatus.RESERVED);
        when(orderRepository.findByIdForUpdate(301L)).thenReturn(Optional.of(order));
        when(orderRepository.saveAndFlush(any(Order.class))).thenAnswer(inv -> inv.getArgument(0));

        assertThatThrownBy(() -> orderService.acquirePaymentClaim(301L, 999L, "TXN-1", new BigDecimal("118.00")))
                .isInstanceOf(AccessDeniedException.class);
        assertThatThrownBy(() -> orderService.acquirePaymentClaim(301L, 10L, "TXN-1", new BigDecimal("50.00")))
                .isInstanceOf(InvalidRequestException.class);

        OrderDTO.PaymentClaimSummaryDTO first =
                orderService.acquirePaymentClaim(301L, 10L, "TXN-1", new BigDecimal("118.00"));
        assertThat(first.getPaymentClaimStatus()).isEqualTo("ACTIVE");
        assertThat(first.getPaymentClaimAttemptId()).isEqualTo("TXN-1");

        // Same attempt ID replay is idempotent
        OrderDTO.PaymentClaimSummaryDTO replay =
                orderService.acquirePaymentClaim(301L, 10L, "TXN-1", new BigDecimal("118.00"));
        assertThat(replay.getPaymentClaimAttemptId()).isEqualTo("TXN-1");

        // Conflicting attempt ID fails cleanly
        assertThatThrownBy(() -> orderService.acquirePaymentClaim(301L, 10L, "TXN-2", new BigDecimal("118.00")))
                .isInstanceOf(OrderStateException.class)
                .hasMessageContaining("Another payment attempt is already active");
    }

    @Test
    void updateOrderStatus_enforcesValidTransitionsAndPreconditions() {
        Order pendingOrder = sampleOrder(100L, 10L, Order.OrderStatus.PENDING, Order.InventoryStatus.PENDING);
        when(orderRepository.findByIdForUpdate(100L)).thenReturn(Optional.of(pendingOrder));

        // Cannot confirm before inventory is RESERVED and payment COMPLETED
        assertThatThrownBy(() -> orderService.updateOrderStatus(100L, Order.OrderStatus.CONFIRMED))
                .isInstanceOf(OrderStateException.class)
                .hasMessageContaining("before inventory is reserved");

        // Cannot jump straight from PENDING to DELIVERED
        assertThatThrownBy(() -> orderService.updateOrderStatus(100L, Order.OrderStatus.DELIVERED))
                .isInstanceOf(OrderStateException.class);

        // Valid confirmation once reserved & paid; fulfillment still blocked until inventory deduction confirms
        pendingOrder.setInventoryStatus(Order.InventoryStatus.RESERVED);
        pendingOrder.setPaymentStatus(Order.PaymentStatus.COMPLETED);
        assertThat(orderService.updateOrderStatus(100L, Order.OrderStatus.CONFIRMED).getOrderStatus())
                .isEqualTo(Order.OrderStatus.CONFIRMED);
        assertThatThrownBy(() -> orderService.updateOrderStatus(100L, Order.OrderStatus.PROCESSING))
                .isInstanceOf(OrderStateException.class)
                .hasMessageContaining("inventory");

        pendingOrder.setInventoryStatus(Order.InventoryStatus.PARTIALLY_CONFIRMED);
        assertThatThrownBy(() -> orderService.updateOrderStatus(100L, Order.OrderStatus.PROCESSING))
                .isInstanceOf(OrderStateException.class)
                .hasMessageContaining("inventory");

        // After inventory deduction confirms all items, PROCESSING -> SHIPPED proceeds safely
        pendingOrder.setInventoryStatus(Order.InventoryStatus.RESERVED);
        orderService.handleInventoryDeducted(100L, 1L);
        assertThat(pendingOrder.getInventoryStatus()).isEqualTo(Order.InventoryStatus.CONFIRMED);
        assertThat(orderService.updateOrderStatus(100L, Order.OrderStatus.PROCESSING).getOrderStatus())
                .isEqualTo(Order.OrderStatus.PROCESSING);
        assertThat(orderService.updateOrderStatus(100L, Order.OrderStatus.SHIPPED).getOrderStatus())
                .isEqualTo(Order.OrderStatus.SHIPPED);

        // Already shipped orders cannot be cancelled
        assertThatThrownBy(() -> orderService.cancelOrder(100L, customerUser))
                .isInstanceOf(OrderStateException.class);
    }

    @Test
    void updateOrderStatus_blocksReconciliationRequiredAndPreconditionsAcrossFulfillmentAndFailed() {
        Order reconciliationOrder = sampleOrder(105L, 10L, Order.OrderStatus.CONFIRMED, Order.InventoryStatus.RESERVED);
        reconciliationOrder.setPaymentStatus(Order.PaymentStatus.COMPLETED);
        reconciliationOrder.setPaymentClaimStatus(Order.PaymentClaimStatus.COMPLETED);
        reconciliationOrder.setReconciliationStatus(Order.ReconciliationStatus.INVENTORY_RECONCILIATION_REQUIRED);
        when(orderRepository.findByIdForUpdate(105L)).thenReturn(Optional.of(reconciliationOrder));

        assertThatThrownBy(() -> orderService.updateOrderStatus(105L, Order.OrderStatus.PROCESSING))
                .isInstanceOf(OrderStateException.class)
                .hasMessageContaining("reconciliation");

        Order refundedOrder = sampleOrder(106L, 10L, Order.OrderStatus.CONFIRMED, Order.InventoryStatus.CONFIRMED);
        refundedOrder.setPaymentStatus(Order.PaymentStatus.REFUNDED);
        when(orderRepository.findByIdForUpdate(106L)).thenReturn(Optional.of(refundedOrder));

        assertThatThrownBy(() -> orderService.updateOrderStatus(106L, Order.OrderStatus.PROCESSING))
                .isInstanceOf(OrderStateException.class);

        Order releasedOrder = sampleOrder(107L, 10L, Order.OrderStatus.PROCESSING, Order.InventoryStatus.RELEASED);
        releasedOrder.setPaymentStatus(Order.PaymentStatus.COMPLETED);
        when(orderRepository.findByIdForUpdate(107L)).thenReturn(Optional.of(releasedOrder));

        assertThatThrownBy(() -> orderService.updateOrderStatus(107L, Order.OrderStatus.SHIPPED))
                .isInstanceOf(OrderStateException.class);

        Order activeClaimPending = sampleOrder(108L, 10L, Order.OrderStatus.PENDING, Order.InventoryStatus.RESERVED);
        activeClaimPending.setPaymentClaimStatus(Order.PaymentClaimStatus.ACTIVE);
        when(orderRepository.findByIdForUpdate(108L)).thenReturn(Optional.of(activeClaimPending));

        assertThatThrownBy(() -> orderService.updateOrderStatus(108L, Order.OrderStatus.FAILED))
                .isInstanceOf(OrderStateException.class);

        Order unpaidPending = sampleOrder(109L, 10L, Order.OrderStatus.PENDING, Order.InventoryStatus.RESERVED);
        when(orderRepository.findByIdForUpdate(109L)).thenReturn(Optional.of(unpaidPending));

        OrderDTO failedDto = orderService.updateOrderStatus(109L, Order.OrderStatus.FAILED);
        assertThat(failedDto.getOrderStatus()).isEqualTo(Order.OrderStatus.FAILED);
        verify(orderEventProducer).publishOrderStatusEvent(unpaidPending, "ORDER_FAILED");
        verify(orderEventProducer).publishOrderCancelled(109L, "ORD-109", 10L, 1L, 2);
    }

    @Test
    void updateOrderStatus_withPaymentClient_blocksRefundedAndPendingRefundWhileAllowingPartialRefund() {
        PaymentClient mockPaymentClient = org.mockito.Mockito.mock(PaymentClient.class);
        OrderService guardedOrderService = new OrderService(
                orderRepository, orderItemRepository, cartRepository,
                catalogClient, inventoryClient, orderEventProducer,
                null, mockPaymentClient, transactionManager);

        Order paidOrder = sampleOrder(110L, 10L, Order.OrderStatus.CONFIRMED, Order.InventoryStatus.CONFIRMED);
        paidOrder.setPaymentStatus(Order.PaymentStatus.COMPLETED);
        paidOrder.setPaymentClaimStatus(Order.PaymentClaimStatus.COMPLETED);
        when(orderRepository.findByIdForUpdate(110L)).thenReturn(Optional.of(paidOrder));
        when(orderRepository.save(any(Order.class))).thenAnswer(inv -> inv.getArgument(0));

        InternalPaymentSummaryResponse refunded = new InternalPaymentSummaryResponse();
        refunded.setOrderId(110L);
        refunded.setStatus("REFUNDED");
        when(mockPaymentClient.authorizeFulfillment(eq(110L), org.mockito.ArgumentMatchers.anyString()))
                .thenReturn(refunded);
        assertThatThrownBy(() -> guardedOrderService.updateOrderStatus(110L, Order.OrderStatus.PROCESSING))
                .isInstanceOf(OrderStateException.class)
                .hasMessageContaining("refunded");

        InternalPaymentSummaryResponse pendingRefund = new InternalPaymentSummaryResponse();
        pendingRefund.setOrderId(110L);
        pendingRefund.setStatus("REFUND_PENDING");
        when(mockPaymentClient.authorizeFulfillment(eq(110L), org.mockito.ArgumentMatchers.anyString()))
                .thenReturn(pendingRefund);
        assertThatThrownBy(() -> guardedOrderService.updateOrderStatus(110L, Order.OrderStatus.PROCESSING))
                .isInstanceOf(OrderStateException.class)
                .hasMessageContaining("pending");

        org.mockito.Mockito.doThrow(new ServiceUnavailableException("Down", "PAYMENT_VERIFICATION_UNAVAILABLE"))
                .when(mockPaymentClient).authorizeFulfillment(eq(110L), org.mockito.ArgumentMatchers.anyString());
        assertThatThrownBy(() -> guardedOrderService.updateOrderStatus(110L, Order.OrderStatus.PROCESSING))
                .isInstanceOf(ServiceUnavailableException.class);

        InternalPaymentSummaryResponse partiallyRefunded = new InternalPaymentSummaryResponse();
        partiallyRefunded.setOrderId(110L);
        partiallyRefunded.setStatus("PARTIALLY_REFUNDED");
        partiallyRefunded.setRefunds(List.of());
        org.mockito.Mockito.doReturn(partiallyRefunded)
                .when(mockPaymentClient).authorizeFulfillment(eq(110L), org.mockito.ArgumentMatchers.anyString());
        OrderDTO allowed = guardedOrderService.updateOrderStatus(110L, Order.OrderStatus.PROCESSING);
        assertThat(allowed.getOrderStatus()).isEqualTo(Order.OrderStatus.PROCESSING);
        verify(mockPaymentClient, org.mockito.Mockito.times(2))
                .releaseFulfillmentSafely(eq(110L), org.mockito.ArgumentMatchers.anyString(), eq(false));
        verify(mockPaymentClient, org.mockito.Mockito.times(1))
                .releaseFulfillmentSafely(eq(110L), org.mockito.ArgumentMatchers.anyString(), eq(true));
    }

    @Test
    void getCustomerOrders_validatesPaginationAndBatchLoadsItems() {
        assertThatThrownBy(() -> orderService.getCustomerOrders(10L, -1, 10, customerUser))
                .isInstanceOf(InvalidRequestException.class);
        assertThatThrownBy(() -> orderService.getCustomerOrders(10L, 0, 101, customerUser))
                .isInstanceOf(InvalidRequestException.class);
        assertThatThrownBy(() -> orderService.getCustomerOrders(10L, 0, 10, otherUser))
                .isInstanceOf(AccessDeniedException.class);

        Order o1 = sampleOrder(101L, 10L, Order.OrderStatus.CONFIRMED, Order.InventoryStatus.RESERVED);
        when(orderRepository.findByCustomerIdOrderByCreatedAtDesc(eq(10L), any(Pageable.class)))
                .thenReturn(new PageImpl<>(List.of(o1)));
        when(orderItemRepository.findByOrderIdIn(List.of(101L))).thenReturn(o1.getItems());

        Page<OrderDTO> page = orderService.getCustomerOrders(10L, 0, 10, customerUser);
        assertThat(page.getTotalElements()).isEqualTo(1);
        assertThat(page.getContent().get(0).getItems()).hasSize(1);

        // F-03: out-of-range empty page preserves totalElements and totalPages; genuine empty reports 0.
        PageRequest outOfRangeReq = PageRequest.of(4, 10);
        when(orderRepository.findAllByOrderByCreatedAtDesc(any(Pageable.class)))
                .thenReturn(new PageImpl<>(List.of(), outOfRangeReq, 25));
        Page<OrderDTO> outOfRangeAdmin = orderService.getAllOrders(4, 10);
        assertThat(outOfRangeAdmin.getContent()).isEmpty();
        assertThat(outOfRangeAdmin.getTotalElements()).isEqualTo(25);
        assertThat(outOfRangeAdmin.getTotalPages()).isEqualTo(3);

        when(orderRepository.findByCustomerIdOrderByCreatedAtDesc(eq(10L), any(Pageable.class)))
                .thenReturn(new PageImpl<>(List.of(), outOfRangeReq, 12));
        Page<OrderDTO> outOfRangeCust = orderService.getCustomerOrders(10L, 4, 10, customerUser);
        assertThat(outOfRangeCust.getContent()).isEmpty();
        assertThat(outOfRangeCust.getTotalElements()).isEqualTo(12);
        assertThat(outOfRangeCust.getTotalPages()).isEqualTo(2);

        when(orderRepository.findAllByOrderByCreatedAtDesc(any(Pageable.class)))
                .thenReturn(new PageImpl<>(List.of(), PageRequest.of(0, 10), 0));
        Page<OrderDTO> trueEmpty = orderService.getAllOrders(0, 10);
        assertThat(trueEmpty.getContent()).isEmpty();
        assertThat(trueEmpty.getTotalElements()).isZero();
    }

    @Test
    void addToCart_retriesBoundedDuplicateFirstCartInsertAndRejectsPersistentConflict() {
        CatalogProductResponse product = activeProduct(1L, "SKU-1", "Wireless Headphones", "149.99");

        when(cartRepository.findByCustomerId(10L)).thenReturn(Optional.empty());
        when(catalogClient.getProductById(1L)).thenReturn(product);
        when(inventoryClient.checkAvailability(1L, 1)).thenReturn(true);
        AtomicLong findAttempts = new AtomicLong();
        when(cartRepository.findByCustomerIdForUpdate(10L)).thenAnswer(inv -> {
            if (findAttempts.incrementAndGet() == 1) {
                return Optional.empty();
            }
            Cart retryCart = new Cart();
            retryCart.setId(77L);
            retryCart.setCustomerId(10L);
            return Optional.of(retryCart);
        });
        AtomicLong saveAttempts = new AtomicLong();
        org.mockito.Mockito.doAnswer(inv -> {
            if (saveAttempts.incrementAndGet() == 1) {
                throw new DataIntegrityViolationException("Duplicate entry '10' for key 'carts.customer_id'");
            }
            return inv.getArgument(0);
        }).when(cartRepository).saveAndFlush(any(Cart.class));

        CartDTO.AddItemRequest req = new CartDTO.AddItemRequest();
        req.setProductId(1L);
        req.setQuantity(1);

        CartDTO saved = orderService.addToCart(10L, req);
        assertThat(saved.getTotalItems()).isEqualTo(1);
        verify(cartRepository, times(2)).saveAndFlush(any(Cart.class));
        // HTTP checks stay outside DB lock/retry loop
        verify(catalogClient, times(1)).getProductById(1L);
        verify(inventoryClient, times(1)).checkAvailability(1L, 1);

        when(cartRepository.findByCustomerIdForUpdate(10L)).thenReturn(Optional.empty());
        when(cartRepository.saveAndFlush(any(Cart.class)))
                .thenThrow(new DataIntegrityViolationException("Persistent conflict"));

        assertThatThrownBy(() -> orderService.addToCart(10L, req))
                .isInstanceOf(ServiceUnavailableException.class)
                .hasMessageContaining("concurrent updates");
    }

    @Test
    void updateCartItem_zeroQuantityRemovesItem() {
        Cart cart = new Cart();
        cart.setCustomerId(10L);
        CartItem item = new CartItem();
        item.setProductId(5L);
        item.setQuantity(1);
        item.setUnitPrice(new BigDecimal("10.00"));
        cart.addItem(item);

        when(cartRepository.findByCustomerId(10L)).thenReturn(Optional.of(cart));
        when(cartRepository.save(any(Cart.class))).thenAnswer(inv -> inv.getArgument(0));

        CartDTO updated = orderService.updateCartItem(10L, 5L, 0);
        assertThat(updated.getItems()).isEmpty();
        verify(catalogClient, never()).getProductById(anyLong());
        verify(inventoryClient, never()).checkAvailability(anyLong(), anyInt());
    }

    @Test
    void getOrderById_throwsWhenMissing() {
        when(orderRepository.findWithItemsById(999L)).thenReturn(Optional.ofNullable(null));
        assertThatThrownBy(() -> orderService.getOrderById(999L, customerUser))
                .isInstanceOf(ResourceNotFoundException.class);
    }

    @Test
    void multiItemCancelOrder_emitsSingleOrderLevelCancelledAlertAndPerItemReleaseEvents() {
        Order multiOrder = sampleOrder(305L, 10L, Order.OrderStatus.PENDING, Order.InventoryStatus.RESERVED);
        OrderItem secondItem = new OrderItem();
        secondItem.setId(2L);
        secondItem.setProductId(2L);
        secondItem.setProductName("Item 2");
        secondItem.setQuantity(3);
        secondItem.setUnitPrice(new BigDecimal("25.00"));
        secondItem.setSubtotal(new BigDecimal("75.00"));
        secondItem.setReservationStatus(OrderItem.ReservationStatus.RESERVED);
        multiOrder.addItem(secondItem);

        when(orderRepository.findByIdForUpdate(305L)).thenReturn(Optional.of(multiOrder));

        OrderDTO cancelled = orderService.cancelOrder(305L, customerUser);
        assertThat(cancelled.getOrderStatus()).isEqualTo(Order.OrderStatus.CANCELLED);

        verify(orderEventProducer, times(1)).publishOrderStatusEvent(multiOrder, "ORDER_CANCELLED");
        verify(orderEventProducer, times(1)).publishOrderCancelled(305L, "ORD-305", 10L, 1L, 2);
        verify(orderEventProducer, times(1)).publishOrderCancelled(305L, "ORD-305", 10L, 2L, 3);
    }

    @Test
    void updateOrderStatus_withConcurrentFulfillmentFence_usesAuthorizeBeforeAdvancing() {
        Order paidConfirmed = sampleOrder(410L, 10L, Order.OrderStatus.CONFIRMED, Order.InventoryStatus.CONFIRMED);
        paidConfirmed.setPaymentStatus(Order.PaymentStatus.COMPLETED);
        paidConfirmed.setPaymentClaimStatus(Order.PaymentClaimStatus.COMPLETED);
        when(orderRepository.findByIdForUpdate(410L)).thenReturn(Optional.of(paidConfirmed));

        PaymentClient mockPaymentClient = org.mockito.Mockito.mock(PaymentClient.class);
        when(mockPaymentClient.authorizeFulfillment(eq(410L), org.mockito.ArgumentMatchers.anyString())).thenThrow(
                new OrderStateException("Cannot advance fulfillment while a payment refund is pending",
                        "PAYMENT_REFUND_BLOCKS_FULFILLMENT"));

        OrderService coordinatedService = new OrderService(
                orderRepository, orderItemRepository, cartRepository, catalogClient,
                inventoryClient, orderEventProducer, null, mockPaymentClient, transactionManager);

        assertThatThrownBy(() -> coordinatedService.updateOrderStatus(410L, Order.OrderStatus.PROCESSING))
                .isInstanceOf(OrderStateException.class)
                .satisfies(ex -> assertThat(((OrderStateException) ex).getErrorCode())
                        .isEqualTo("PAYMENT_REFUND_BLOCKS_FULFILLMENT"));
        assertThat(paidConfirmed.getOrderStatus()).isEqualTo(Order.OrderStatus.CONFIRMED);
        verify(mockPaymentClient, never()).releaseFulfillmentSafely(anyLong(), org.mockito.ArgumentMatchers.anyString());
    }

    @Test
    void checkB_expiredAuthorizationBeforeAndDuringTx2Commit_abortsOrderAndCleansFenceSafely() {
        Order paidConfirmed = sampleOrder(420L, 10L, Order.OrderStatus.CONFIRMED, Order.InventoryStatus.CONFIRMED);
        paidConfirmed.setPaymentStatus(Order.PaymentStatus.COMPLETED);
        paidConfirmed.setPaymentClaimStatus(Order.PaymentClaimStatus.COMPLETED);
        paidConfirmed.getItems().get(0).setReservationStatus(OrderItem.ReservationStatus.CONFIRMED);

        AtomicLong nowMs = new AtomicLong(1_000_000L);
        Clock testClock = new Clock() {
            @Override public ZoneOffset getZone() { return ZoneOffset.UTC; }
            @Override public Clock withZone(java.time.ZoneId zone) { return this; }
            @Override public Instant instant() { return Instant.ofEpochMilli(nowMs.get()); }
        };

        PaymentClient mockPaymentClient = org.mockito.Mockito.mock(PaymentClient.class);
        when(orderRepository.findByIdForUpdate(420L)).thenReturn(Optional.of(paidConfirmed));
        when(orderRepository.saveAndFlush(any(Order.class))).thenAnswer(inv -> inv.getArgument(0));
        when(mockPaymentClient.authorizeFulfillment(eq(420L), org.mockito.ArgumentMatchers.anyString())).thenAnswer(inv -> {
            // Case 1: Clock expires (>15s) right after authorizeFulfillment before TX2 enters
            nowMs.addAndGet(16_000L);
            InternalPaymentSummaryResponse ok = new InternalPaymentSummaryResponse();
            ok.setOrderId(420L);
            ok.setStatus("COMPLETED");
            ok.setRefunds(List.of());
            return ok;
        });

        OrderService timedService = new OrderService(
                orderRepository, orderItemRepository, cartRepository, catalogClient,
                inventoryClient, orderEventProducer, null, mockPaymentClient, transactionManager, testClock);

        assertThatThrownBy(() -> timedService.updateOrderStatus(420L, Order.OrderStatus.PROCESSING))
                .isInstanceOf(ServiceUnavailableException.class)
                .satisfies(ex -> assertThat(((ServiceUnavailableException) ex).getErrorCode())
                        .isEqualTo("PAYMENT_VERIFICATION_UNAVAILABLE"));
        assertThat(paidConfirmed.getOrderStatus()).isEqualTo(Order.OrderStatus.CONFIRMED);
        assertThat(paidConfirmed.getFulfillmentFenceToken()).isNull();
        verify(mockPaymentClient).releaseFulfillmentSafely(eq(420L), org.mockito.ArgumentMatchers.anyString(), eq(false));

        // Case 2: Lock wait inside TX2 causes expiration after pre-TX2 check passed
        nowMs.set(2_000_000L);
        org.mockito.Mockito.reset(mockPaymentClient);
        when(mockPaymentClient.authorizeFulfillment(eq(420L), org.mockito.ArgumentMatchers.anyString())).thenAnswer(inv -> {
            InternalPaymentSummaryResponse ok = new InternalPaymentSummaryResponse();
            ok.setOrderId(420L);
            ok.setStatus("COMPLETED");
            ok.setRefunds(List.of());
            return ok;
        });
        AtomicLong forUpdateCalls = new AtomicLong(0);
        when(orderRepository.findByIdForUpdate(420L)).thenAnswer(inv -> {
            long c = forUpdateCalls.incrementAndGet();
            if (c == 2L) {
                // TX2 lock acquisition took >15s
                nowMs.addAndGet(16_000L);
            }
            return Optional.of(paidConfirmed);
        });

        assertThatThrownBy(() -> timedService.updateOrderStatus(420L, Order.OrderStatus.PROCESSING))
                .isInstanceOf(ServiceUnavailableException.class)
                .satisfies(ex -> assertThat(((ServiceUnavailableException) ex).getErrorCode())
                        .isEqualTo("PAYMENT_VERIFICATION_UNAVAILABLE"));
        assertThat(paidConfirmed.getOrderStatus()).isEqualTo(Order.OrderStatus.CONFIRMED);
        assertThat(paidConfirmed.getFulfillmentFenceToken()).isNull();
        verify(mockPaymentClient).releaseFulfillmentSafely(eq(420L), org.mockito.ArgumentMatchers.anyString(), eq(false));
    }

    @Test
    void checkB_uncertainTx2CommitFailure_retainsFailClosedFenceWithoutReleasingPayment() {
        Order paidConfirmed = sampleOrder(421L, 10L, Order.OrderStatus.CONFIRMED, Order.InventoryStatus.CONFIRMED);
        paidConfirmed.setPaymentStatus(Order.PaymentStatus.COMPLETED);
        paidConfirmed.setPaymentClaimStatus(Order.PaymentClaimStatus.COMPLETED);
        paidConfirmed.getItems().get(0).setReservationStatus(OrderItem.ReservationStatus.CONFIRMED);

        PaymentClient mockPaymentClient = org.mockito.Mockito.mock(PaymentClient.class);
        when(orderRepository.findByIdForUpdate(421L)).thenReturn(Optional.of(paidConfirmed));
        AtomicLong saves = new AtomicLong(0);
        when(orderRepository.saveAndFlush(any(Order.class))).thenAnswer(inv -> {
            if (saves.incrementAndGet() == 2L) {
                throw new RuntimeException("Simulated DB commit ambiguity");
            }
            return inv.getArgument(0);
        });
        InternalPaymentSummaryResponse ok = new InternalPaymentSummaryResponse();
        ok.setOrderId(421L);
        ok.setStatus("COMPLETED");
        ok.setRefunds(List.of());
        when(mockPaymentClient.authorizeFulfillment(eq(421L), org.mockito.ArgumentMatchers.anyString())).thenReturn(ok);

        OrderService svc = new OrderService(
                orderRepository, orderItemRepository, cartRepository, catalogClient,
                inventoryClient, orderEventProducer, null, mockPaymentClient, transactionManager);

        assertThatThrownBy(() -> svc.updateOrderStatus(421L, Order.OrderStatus.PROCESSING))
                .isInstanceOf(RuntimeException.class)
                .hasMessageContaining("Simulated DB commit ambiguity");
        verify(orderRepository, org.mockito.Mockito.times(2)).findByIdForUpdate(421L);
        verify(mockPaymentClient, never()).releaseFulfillmentSafely(
                anyLong(), org.mockito.ArgumentMatchers.anyString(), eq(false));
        verify(mockPaymentClient, never()).releaseFulfillmentSafely(
                anyLong(), org.mockito.ArgumentMatchers.anyString(), eq(true));
    }

    @Test
    void getDashboardStats_aggregatesGroupedCountsWithZeroDefaultsAndEmptyDatabase() {
        when(orderRepository.countGroupedByOrderStatus()).thenReturn(List.of(
                orderStatusCount(Order.OrderStatus.PENDING, 3L),
                orderStatusCount(Order.OrderStatus.CONFIRMED, 4L),
                orderStatusCount(Order.OrderStatus.OUT_FOR_DELIVERY, 2L),
                orderStatusCount(Order.OrderStatus.CANCELLED, 1L)
        ));

        Map<String, Object> stats = orderService.getDashboardStats();
        assertThat(stats).containsEntry("totalOrders", 10L)
                .containsEntry("pendingOrders", 3L)
                .containsEntry("confirmedOrders", 4L)
                .containsEntry("processingOrders", 0L)
                .containsEntry("shippedOrders", 0L)
                .containsEntry("deliveredOrders", 0L)
                .containsEntry("cancelledOrders", 1L)
                .containsEntry("failedOrders", 0L);

        when(orderRepository.countGroupedByOrderStatus()).thenReturn(List.of());
        Map<String, Object> emptyStats = orderService.getDashboardStats();
        assertThat(emptyStats).containsEntry("totalOrders", 0L)
                .containsEntry("pendingOrders", 0L)
                .containsEntry("confirmedOrders", 0L)
                .containsEntry("processingOrders", 0L)
                .containsEntry("shippedOrders", 0L)
                .containsEntry("deliveredOrders", 0L)
                .containsEntry("cancelledOrders", 0L)
                .containsEntry("failedOrders", 0L);

        verify(orderRepository, times(2)).countGroupedByOrderStatus();
        verify(orderRepository, never()).count();
    }

    private static OrderRepository.OrderStatusCount orderStatusCount(Order.OrderStatus status, long count) {
        return new OrderRepository.OrderStatusCount() {
            @Override
            public Order.OrderStatus getStatus() {
                return status;
            }

            @Override
            public long getCount() {
                return count;
            }
        };
    }

    private CatalogProductResponse activeProduct(Long id, String sku, String name, String finalPrice) {
        CatalogProductResponse p = new CatalogProductResponse();
        p.setId(id);
        p.setSku(sku);
        p.setName(name);
        p.setPrice(new BigDecimal(finalPrice));
        p.setFinalPrice(new BigDecimal(finalPrice));
        p.setStatus("ACTIVE");
        return p;
    }

    private Order sampleOrder(Long id, Long customerId, Order.OrderStatus status, Order.InventoryStatus invStatus) {
        Order order = new Order();
        order.setId(id);
        order.setOrderNumber("ORD-" + id);
        order.setCustomerId(customerId);
        order.setTotalAmount(new BigDecimal("100.00"));
        order.setTaxAmount(new BigDecimal("18.00"));
        order.setShippingAmount(BigDecimal.ZERO);
        order.setFinalAmount(new BigDecimal("118.00"));
        order.setOrderStatus(status);
        order.setPaymentStatus(Order.PaymentStatus.PENDING);
        order.setInventoryStatus(invStatus);
        order.setShippingAddress("221B Baker Street");
        order.setItems(new ArrayList<>());

        OrderItem item = new OrderItem();
        item.setId(1L);
        item.setProductId(1L);
        item.setProductName("Item 1");
        item.setQuantity(2);
        item.setUnitPrice(new BigDecimal("50.00"));
        item.setSubtotal(new BigDecimal("100.00"));
        item.setReservationStatus(invStatus == Order.InventoryStatus.RESERVED
                ? OrderItem.ReservationStatus.RESERVED
                : OrderItem.ReservationStatus.PENDING);
        order.addItem(item);
        return order;
    }
}
