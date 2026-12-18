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
import com.ecommerce.order.entity.OrderOutboxEvent;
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
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.dao.PessimisticLockingFailureException;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Clock;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Collections;
import java.util.EnumMap;
import java.util.EnumSet;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.TreeMap;
import java.util.UUID;
import java.util.stream.Collectors;

/**
 * Coordinates shopping cart management, server-side checkout pricing/validation,
 * order lifecycle transitions, and inventory/payment Kafka event reconciliation.
 */
@Service
public class OrderService {

    private static final Logger logger = LoggerFactory.getLogger(OrderService.class);

    private static final BigDecimal TAX_RATE = new BigDecimal("0.18");
    private static final BigDecimal APPAREL_5_PCT_INCLUSIVE_CEILING = new BigDecimal("2625.00");
    private static final BigDecimal STANDARD_SHIPPING = new BigDecimal("99.00");
    private static final BigDecimal FREE_SHIPPING_THRESHOLD = new BigDecimal("1999.00");
    private static final int MAX_ITEM_QUANTITY = 1000;
    private static final int MAX_CART_LOCK_RETRIES = 4;
    private static final int MAX_PAGE_SIZE = 100;
    private static final int MAX_REASON_LENGTH = 500;

    private static final Map<Order.OrderStatus, Set<Order.OrderStatus>> ALLOWED_TRANSITIONS;

    static {
        Map<Order.OrderStatus, Set<Order.OrderStatus>> transitions = new EnumMap<>(Order.OrderStatus.class);
        transitions.put(Order.OrderStatus.PENDING,
                EnumSet.of(Order.OrderStatus.CONFIRMED, Order.OrderStatus.CANCELLED, Order.OrderStatus.FAILED));
        transitions.put(Order.OrderStatus.CONFIRMED,
                EnumSet.of(Order.OrderStatus.PROCESSING));
        transitions.put(Order.OrderStatus.PROCESSING,
                EnumSet.of(Order.OrderStatus.SHIPPED));
        transitions.put(Order.OrderStatus.SHIPPED,
                EnumSet.of(Order.OrderStatus.OUT_FOR_DELIVERY));
        transitions.put(Order.OrderStatus.OUT_FOR_DELIVERY,
                EnumSet.of(Order.OrderStatus.DELIVERED));
        transitions.put(Order.OrderStatus.DELIVERED, EnumSet.noneOf(Order.OrderStatus.class));
        transitions.put(Order.OrderStatus.CANCELLED, EnumSet.noneOf(Order.OrderStatus.class));
        transitions.put(Order.OrderStatus.FAILED, EnumSet.noneOf(Order.OrderStatus.class));
        ALLOWED_TRANSITIONS = Collections.unmodifiableMap(transitions);
    }

    private final OrderRepository orderRepository;
    private final OrderItemRepository orderItemRepository;
    private final CartRepository cartRepository;
    private final CatalogClient catalogClient;
    private final InventoryClient inventoryClient;
    private final PaymentClient paymentClient;
    private final OrderEventProducer orderEventProducer;
    private final OrderOutboxService orderOutboxService;
    private final TransactionTemplate transactionTemplate;
    private final TransactionTemplate requiresNewTransactionTemplate;
    private final String defaultCurrency;
    private final Clock clock;

    public OrderService(
            OrderRepository orderRepository,
            OrderItemRepository orderItemRepository,
            CartRepository cartRepository,
            CatalogClient catalogClient,
            InventoryClient inventoryClient,
            OrderEventProducer orderEventProducer,
            PlatformTransactionManager transactionManager) {
        this(orderRepository, orderItemRepository, cartRepository, catalogClient,
                inventoryClient, orderEventProducer, null, null, transactionManager, Clock.systemDefaultZone(), "INR");
    }

    public OrderService(
            OrderRepository orderRepository,
            OrderItemRepository orderItemRepository,
            CartRepository cartRepository,
            CatalogClient catalogClient,
            InventoryClient inventoryClient,
            OrderEventProducer orderEventProducer,
            OrderOutboxService orderOutboxService,
            PlatformTransactionManager transactionManager) {
        this(orderRepository, orderItemRepository, cartRepository, catalogClient,
                inventoryClient, orderEventProducer, orderOutboxService, null, transactionManager, Clock.systemDefaultZone(), "INR");
    }

    public OrderService(
            OrderRepository orderRepository,
            OrderItemRepository orderItemRepository,
            CartRepository cartRepository,
            CatalogClient catalogClient,
            InventoryClient inventoryClient,
            OrderEventProducer orderEventProducer,
            OrderOutboxService orderOutboxService,
            PaymentClient paymentClient,
            PlatformTransactionManager transactionManager) {
        this(orderRepository, orderItemRepository, cartRepository, catalogClient,
                inventoryClient, orderEventProducer, orderOutboxService, paymentClient, transactionManager,
                Clock.systemDefaultZone(), "INR");
    }

    @Autowired
    public OrderService(
            OrderRepository orderRepository,
            OrderItemRepository orderItemRepository,
            CartRepository cartRepository,
            CatalogClient catalogClient,
            InventoryClient inventoryClient,
            OrderEventProducer orderEventProducer,
            OrderOutboxService orderOutboxService,
            PaymentClient paymentClient,
            PlatformTransactionManager transactionManager,
            ObjectProvider<Clock> clockProvider,
            @Value("${order.currency:INR}") String defaultCurrency) {
        this(orderRepository, orderItemRepository, cartRepository, catalogClient,
                inventoryClient, orderEventProducer, orderOutboxService, paymentClient, transactionManager,
                clockProvider.getIfAvailable(Clock::systemDefaultZone), defaultCurrency);
    }

    public OrderService(
            OrderRepository orderRepository,
            OrderItemRepository orderItemRepository,
            CartRepository cartRepository,
            CatalogClient catalogClient,
            InventoryClient inventoryClient,
            OrderEventProducer orderEventProducer,
            OrderOutboxService orderOutboxService,
            PaymentClient paymentClient,
            PlatformTransactionManager transactionManager,
            Clock clock) {
        this(orderRepository, orderItemRepository, cartRepository, catalogClient,
                inventoryClient, orderEventProducer, orderOutboxService, paymentClient, transactionManager,
                clock, "INR");
    }

    public OrderService(
            OrderRepository orderRepository,
            OrderItemRepository orderItemRepository,
            CartRepository cartRepository,
            CatalogClient catalogClient,
            InventoryClient inventoryClient,
            OrderEventProducer orderEventProducer,
            OrderOutboxService orderOutboxService,
            PaymentClient paymentClient,
            PlatformTransactionManager transactionManager,
            Clock clock,
            String defaultCurrency) {
        this.orderRepository = orderRepository;
        this.orderItemRepository = orderItemRepository;
        this.cartRepository = cartRepository;
        this.catalogClient = catalogClient;
        this.inventoryClient = inventoryClient;
        this.orderEventProducer = orderEventProducer;
        this.orderOutboxService = orderOutboxService;
        this.paymentClient = paymentClient;
        this.transactionTemplate = new TransactionTemplate(transactionManager);
        this.requiresNewTransactionTemplate = new TransactionTemplate(transactionManager);
        this.requiresNewTransactionTemplate.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        this.clock = clock != null ? clock : Clock.systemDefaultZone();
        this.defaultCurrency = (defaultCurrency != null && !defaultCurrency.isBlank())
                ? defaultCurrency.trim().toUpperCase(Locale.ROOT)
                : "INR";
    }

    // ===================== Cart Operations =====================

    @Transactional(readOnly = true)
    public CartDTO getCart(Long customerId) {
        return cartRepository.findByCustomerId(customerId)
                .map(this::mapCartToDTO)
                .orElseGet(() -> emptyCartDTO(customerId));
    }

    /**
     * Adds a product to the authenticated customer's cart after verifying active catalog
     * pricing and advisory inventory availability outside any database write lock.
     */
    public CartDTO addToCart(Long customerId, CartDTO.AddItemRequest request) {
        Long productId = request.getProductId();
        int existingQty = cartRepository.findByCustomerId(customerId)
                .flatMap(cart -> cart.getItems().stream()
                        .filter(item -> item.getProductId().equals(productId))
                        .findFirst()
                        .map(CartItem::getQuantity))
                .orElse(0);

        int projectedQty = existingQty + request.getQuantity();
        if (projectedQty > MAX_ITEM_QUANTITY) {
            throw new InvalidRequestException(
                    "Total cart quantity for a single product cannot exceed " + MAX_ITEM_QUANTITY,
                    "QUANTITY_LIMIT_EXCEEDED");
        }

        CatalogProductResponse product = verifyActiveCatalogProduct(productId);
        verifyStockAvailable(productId, projectedQty, product.getName());
        BigDecimal unitPrice = resolveAuthoritativePrice(product);

        return persistCartAdditionWithRetry(customerId, product, unitPrice, request.getQuantity());
    }

    private CartDTO persistCartAdditionWithRetry(
            Long customerId,
            CatalogProductResponse product,
            BigDecimal unitPrice,
            int addedQuantity) {
        Long productId = product.getId();
        for (int attempt = 1; attempt <= MAX_CART_LOCK_RETRIES; attempt++) {
            try {
                return requiresNewTransactionTemplate.execute(status -> {
                    Cart cart = cartRepository.findByCustomerIdForUpdate(customerId)
                            .orElseGet(() -> {
                                Cart newCart = new Cart();
                                newCart.setCustomerId(customerId);
                                newCart.setCurrency(defaultCurrency);
                                return newCart;
                            });

                    String cartCurrency = cart.getCurrency() != null
                            ? cart.getCurrency().trim().toUpperCase(Locale.ROOT)
                            : defaultCurrency;
                    if (!cart.getItems().isEmpty() && !defaultCurrency.equals(cartCurrency)) {
                        throw new OrderStateException(
                                "Cart contains items in " + cartCurrency + "; clear cart before adding " + defaultCurrency + " items",
                                "CURRENCY_MISMATCH");
                    }
                    cart.setCurrency(defaultCurrency);

                    Optional<CartItem> existingItem = cart.getItems().stream()
                            .filter(item -> item.getProductId().equals(productId))
                            .findFirst();

                    if (existingItem.isPresent()) {
                        CartItem item = existingItem.get();
                        int updatedQty = item.getQuantity() + addedQuantity;
                        if (updatedQty > MAX_ITEM_QUANTITY) {
                            throw new InvalidRequestException(
                                    "Total cart quantity for a single product cannot exceed " + MAX_ITEM_QUANTITY,
                                    "QUANTITY_LIMIT_EXCEEDED");
                        }
                        populateCartItem(item, product, unitPrice, updatedQty);
                    } else {
                        CartItem newItem = new CartItem();
                        newItem.setProductId(productId);
                        populateCartItem(newItem, product, unitPrice, addedQuantity);
                        cart.addItem(newItem);
                    }

                    Cart saved = cartRepository.saveAndFlush(cart);
                    return mapCartToDTO(saved);
                });
            } catch (DataIntegrityViolationException | PessimisticLockingFailureException ex) {
                if (attempt == MAX_CART_LOCK_RETRIES) {
                    throw new ServiceUnavailableException(
                            "Unable to update shopping cart due to concurrent updates; please try again",
                            "CART_CONCURRENCY_CONFLICT",
                            ex);
                }
                logger.debug("Retrying cart addition after concurrent cart lock/insert collision (customerId={}, attempt={})",
                        customerId, attempt);
            }
        }
        throw new IllegalStateException("Unreachable cart retry termination");
    }

    private void populateCartItem(
            CartItem item,
            CatalogProductResponse product,
            BigDecimal unitPrice,
            int quantity) {
        item.setQuantity(quantity);
        item.setUnitPrice(unitPrice);
        item.setProductName(product.getName());
        item.setProductSku(product.getSku());
        item.setImageUrl(product.getImageUrl());
    }

    public CartDTO updateCartItem(Long customerId, Long productId, Integer quantity) {
        if (quantity != null && quantity == 0) {
            return removeFromCart(customerId, productId);
        }
        if (quantity == null || quantity < 0 || quantity > MAX_ITEM_QUANTITY) {
            throw new InvalidRequestException("Quantity must be between 0 and " + MAX_ITEM_QUANTITY, "INVALID_QUANTITY");
        }

        CatalogProductResponse product = verifyActiveCatalogProduct(productId);
        verifyStockAvailable(productId, quantity, product.getName());
        BigDecimal unitPrice = resolveAuthoritativePrice(product);

        return transactionTemplate.execute(status -> {
            Cart cart = cartRepository.findByCustomerIdForUpdate(customerId)
                    .orElseThrow(() -> new ResourceNotFoundException("Cart not found for customer: " + customerId, "CART_NOT_FOUND"));

            String cartCurrency = cart.getCurrency() != null
                    ? cart.getCurrency().trim().toUpperCase(Locale.ROOT)
                    : defaultCurrency;
            if (!cart.getItems().isEmpty() && !defaultCurrency.equals(cartCurrency)) {
                throw new OrderStateException(
                        "Cart contains items in " + cartCurrency + "; clear cart before updating with " + defaultCurrency + " prices",
                        "CURRENCY_MISMATCH");
            }
            cart.setCurrency(defaultCurrency);

            CartItem item = cart.getItems().stream()
                    .filter(ci -> ci.getProductId().equals(productId))
                    .findFirst()
                    .orElseThrow(() -> new ResourceNotFoundException("Product not found in cart: " + productId, "CART_ITEM_NOT_FOUND"));

            populateCartItem(item, product, unitPrice, quantity);

            Cart saved = cartRepository.save(cart);
            return mapCartToDTO(saved);
        });
    }

    @Transactional
    public CartDTO removeFromCart(Long customerId, Long productId) {
        Cart cart = cartRepository.findByCustomerIdForUpdate(customerId)
                .orElseThrow(() -> new ResourceNotFoundException("Cart not found for customer: " + customerId, "CART_NOT_FOUND"));

        cart.getItems().removeIf(item -> item.getProductId().equals(productId));
        Cart saved = cartRepository.save(cart);
        return mapCartToDTO(saved);
    }

    @Transactional
    public void clearCart(Long customerId) {
        cartRepository.findByCustomerIdForUpdate(customerId).ifPresent(cart -> {
            cart.getItems().clear();
            cartRepository.save(cart);
        });
    }

    // ===================== Order Creation & Idempotency =====================

    /**
     * Places a new order for the authenticated customer.
     *
     * <p>Duplicate product IDs are consolidated before validation so each product maps to
     * exactly one Inventory Service reservation key. Catalog prices and stock checks run
     * before acquiring any database transaction, and Kafka publication failures leave the
     * order marked with {@code failureReason} while propagating {@link ServiceUnavailableException}
     * so clients can safely retry with the same {@code idempotencyKey}.</p>
     */
    public OrderDTO createOrder(Long customerId, OrderDTO.CreateOrderRequest request, String headerIdempotencyKey) {
        String idempotencyKey = resolveIdempotencyKey(headerIdempotencyKey, request.getIdempotencyKey());
        String normalizedAddress = request.getShippingAddress().trim();

        boolean fromCart = request.getItems() == null || request.getItems().isEmpty();
        if (idempotencyKey != null) {
            Optional<Order> existingOpt = orderRepository.findByCustomerIdAndIdempotencyKey(customerId, idempotencyKey);
            if (existingOpt.isPresent()) {
                Order existing = existingOpt.get();
                Map<Long, Integer> replayQuantities = resolveReplayQuantities(customerId, request, fromCart, existing);
                String replayHash = computeRequestHash(normalizedAddress, replayQuantities);
                return handleIdempotentReplay(existing, replayHash);
            }
        }

        Map<Long, Integer> consolidatedQuantities = consolidateOrderItems(customerId, request, fromCart, defaultCurrency);
        String requestHash = computeRequestHash(normalizedAddress, consolidatedQuantities);

        // Verify product status, authoritative pricing, and current stock before opening a DB write transaction.
        List<VerifiedOrderLine> verifiedLines = new ArrayList<>(consolidatedQuantities.size());
        BigDecimal totalAmount = BigDecimal.ZERO;
        for (Map.Entry<Long, Integer> entry : consolidatedQuantities.entrySet()) {
            Long productId = entry.getKey();
            int quantity = entry.getValue();
            CatalogProductResponse product = verifyActiveCatalogProduct(productId);
            verifyStockAvailable(productId, quantity, product.getName());

            BigDecimal unitPrice = resolveAuthoritativePrice(product);
            BigDecimal lineSubtotal = unitPrice.multiply(BigDecimal.valueOf(quantity))
                    .setScale(2, RoundingMode.HALF_UP);
            totalAmount = totalAmount.add(lineSubtotal);

            int gstRatePercent = resolveItemGstRatePercent(
                    product.getSku(), product.getCategoryId(), product.getCategoryName(), unitPrice);
            verifiedLines.add(new VerifiedOrderLine(
                    product.getId(), product.getName(), product.getSku(),
                    quantity, unitPrice, lineSubtotal, gstRatePercent));
        }

        BigDecimal shippingAmount = totalAmount.compareTo(FREE_SHIPPING_THRESHOLD) >= 0
                ? BigDecimal.ZERO.setScale(2, RoundingMode.HALF_UP)
                : STANDARD_SHIPPING;
        BigDecimal taxAmount;
        BigDecimal finalAmount;
        if ("INR".equals(defaultCurrency)) {
            // Researched INR retail prices and flat delivery fees are GST-inclusive per Legal Metrology & composite supply (Sec 8 CGST Act).
            taxAmount = calculateInclusiveGstAmount(verifiedLines, totalAmount, shippingAmount);
            finalAmount = totalAmount.add(shippingAmount).setScale(2, RoundingMode.HALF_UP);
        } else {
            taxAmount = totalAmount.multiply(TAX_RATE).setScale(2, RoundingMode.HALF_UP);
            finalAmount = totalAmount.add(taxAmount).add(shippingAmount).setScale(2, RoundingMode.HALF_UP);
        }

        PersistenceResult result = persistNewOrder(
                customerId, normalizedAddress, idempotencyKey, requestHash,
                fromCart, totalAmount, taxAmount, shippingAmount, finalAmount, verifiedLines);

        if (result.replayDto() != null) {
            return result.replayDto();
        }

        Order savedOrder = result.savedOrder();
        try {
            orderEventProducer.publishOrderCreated(savedOrder);
        } catch (ServiceUnavailableException ex) {
            recordDispatchFailure(savedOrder.getId(), "Event broker unavailable while requesting inventory reservation");
            throw ex;
        }

        logger.info("Order created: orderNumber={}, customerId={}, items={}, finalAmount={}",
                savedOrder.getOrderNumber(), customerId, savedOrder.getItems().size(), savedOrder.getFinalAmount());
        return mapOrderToDTO(savedOrder);
    }

    private OrderDTO handleIdempotentReplay(Order existing, String incomingRequestHash) {
        if (existing.getRequestHash() != null && !existing.getRequestHash().equals(incomingRequestHash)) {
            throw new OrderStateException(
                    "Idempotency key has already been used for a different order payload",
                    "IDEMPOTENCY_CONFLICT");
        }
        // Recoverable retry: if initial Kafka dispatch failed, clear marker and retry publishing.
        if (existing.getOrderStatus() == Order.OrderStatus.PENDING
                && existing.getInventoryStatus() == Order.InventoryStatus.PENDING
                && existing.getFailureReason() != null) {
            orderEventProducer.publishOrderCreated(existing);
            Order cleared = requiresNewTransactionTemplate.execute(status -> {
                Order locked = orderRepository.findByIdForUpdate(existing.getId()).orElse(existing);
                locked.setFailureReason(null);
                return orderRepository.save(locked);
            });
            return mapOrderToDTO(cleared != null ? cleared : existing);
        }
        return mapOrderToDTO(existing);
    }

    private PersistenceResult persistNewOrder(
            Long customerId,
            String shippingAddress,
            String idempotencyKey,
            String requestHash,
            boolean fromCart,
            BigDecimal totalAmount,
            BigDecimal taxAmount,
            BigDecimal shippingAmount,
            BigDecimal finalAmount,
            List<VerifiedOrderLine> verifiedLines) {
        try {
            TxSaveOutcome outcome = transactionTemplate.execute(status -> {
                if (idempotencyKey != null) {
                    Optional<Order> existing = orderRepository.findByCustomerIdAndIdempotencyKey(customerId, idempotencyKey);
                    if (existing.isPresent()) {
                        return new TxSaveOutcome(existing.get(), true);
                    }
                }

                Order order = new Order();
                order.setOrderNumber(generateOrderNumber());
                order.setCustomerId(customerId);
                order.setTotalAmount(totalAmount.setScale(2, RoundingMode.HALF_UP));
                order.setTaxAmount(taxAmount);
                order.setShippingAmount(shippingAmount);
                order.setFinalAmount(finalAmount);
                order.setCurrency(defaultCurrency);
                order.setOrderStatus(Order.OrderStatus.PENDING);
                order.setPaymentStatus(Order.PaymentStatus.PENDING);
                order.setInventoryStatus(Order.InventoryStatus.PENDING);
                order.setShippingAddress(shippingAddress);
                order.setIdempotencyKey(idempotencyKey);
                order.setRequestHash(requestHash);

                for (VerifiedOrderLine line : verifiedLines) {
                    OrderItem item = new OrderItem();
                    item.setProductId(line.productId());
                    item.setProductName(line.productName());
                    item.setProductSku(line.productSku());
                    item.setQuantity(line.quantity());
                    item.setUnitPrice(line.unitPrice());
                    item.setSubtotal(line.subtotal());
                    item.setReservationStatus(OrderItem.ReservationStatus.PENDING);
                    order.addItem(item);
                }

                Order persisted = orderRepository.saveAndFlush(order);
                if (fromCart) {
                    cartRepository.findByCustomerIdForUpdate(customerId).ifPresent(cart -> {
                        String cartCurrency = cart.getCurrency() != null
                                ? cart.getCurrency().trim().toUpperCase(Locale.ROOT)
                                : defaultCurrency;
                        if (!cart.getItems().isEmpty() && !defaultCurrency.equals(cartCurrency)) {
                            throw new OrderStateException(
                                    "Cart currency (" + cartCurrency + ") does not match order currency (" + defaultCurrency + ")",
                                    "CURRENCY_MISMATCH");
                        }
                        cart.getItems().clear();
                        cart.setCurrency(defaultCurrency);
                        cartRepository.save(cart);
                    });
                }
                return new TxSaveOutcome(persisted, false);
            });

            if (outcome == null) {
                throw new IllegalStateException("Order persistence returned null");
            }
            if (outcome.existingReplay()) {
                return new PersistenceResult(null, handleIdempotentReplay(outcome.order(), requestHash));
            }
            return new PersistenceResult(outcome.order(), null);
        } catch (DataIntegrityViolationException ex) {
            if (idempotencyKey != null) {
                Order existing = orderRepository.findByCustomerIdAndIdempotencyKey(customerId, idempotencyKey)
                        .orElseThrow(() -> ex);
                return new PersistenceResult(null, handleIdempotentReplay(existing, requestHash));
            }
            throw ex;
        }
    }

    private void recordDispatchFailure(Long orderId, String reason) {
        try {
            requiresNewTransactionTemplate.executeWithoutResult(status ->
                    orderRepository.findByIdForUpdate(orderId).ifPresent(order -> {
                        order.setFailureReason(truncateReason(reason));
                        orderRepository.save(order);
                    }));
        } catch (Exception ex) {
            logger.error("Could not persist dispatch failure marker for orderId={}: {}", orderId, ex.getMessage());
        }
    }

    // ===================== Order Queries =====================

    @Transactional(readOnly = true)
    public OrderDTO getOrderById(Long orderId, AuthenticatedUser currentUser) {
        Order order = orderRepository.findWithItemsById(orderId)
                .orElseThrow(() -> new ResourceNotFoundException("Order not found with id: " + orderId, "ORDER_NOT_FOUND"));
        enforceOrderOwnership(order, currentUser);
        return mapOrderToDTO(order);
    }

    @Transactional(readOnly = true)
    public OrderDTO getOrderByNumber(String orderNumber, AuthenticatedUser currentUser) {
        Order order = orderRepository.findWithItemsByOrderNumber(orderNumber)
                .orElseThrow(() -> new ResourceNotFoundException("Order not found: " + orderNumber, "ORDER_NOT_FOUND"));
        enforceOrderOwnership(order, currentUser);
        return mapOrderToDTO(order);
    }

    @Transactional(readOnly = true)
    public List<OrderDTO.OrderItemDTO> getOrderItems(Long orderId, AuthenticatedUser currentUser) {
        return getOrderById(orderId, currentUser).getItems();
    }

    @Transactional(readOnly = true)
    public Page<OrderDTO> getCustomerOrders(Long customerId, int page, int size, AuthenticatedUser currentUser) {
        if (!currentUser.isAdmin() && !customerId.equals(currentUser.getUserId())) {
            throw new AccessDeniedException("You are not authorized to view orders for another customer");
        }
        validatePagination(page, size);
        Page<Order> orders = orderRepository.findByCustomerIdOrderByCreatedAtDesc(customerId, PageRequest.of(page, size));
        return mapPagedOrdersWithBatchItems(orders);
    }

    @Transactional(readOnly = true)
    public Page<OrderDTO> getAllOrders(int page, int size) {
        validatePagination(page, size);
        Page<Order> orders = orderRepository.findAllByOrderByCreatedAtDesc(PageRequest.of(page, size));
        return mapPagedOrdersWithBatchItems(orders);
    }

    @Transactional(readOnly = true)
    public Map<String, Object> getDashboardStats() {
        Map<Order.OrderStatus, Long> countsByStatus = new EnumMap<>(Order.OrderStatus.class);
        long totalOrders = 0L;
        for (OrderRepository.OrderStatusCount row : orderRepository.countGroupedByOrderStatus()) {
            long count = row.getCount();
            totalOrders += count;
            if (row.getStatus() != null) {
                countsByStatus.put(row.getStatus(), count);
            }
        }
        Map<String, Object> stats = new LinkedHashMap<>();
        stats.put("totalOrders", totalOrders);
        stats.put("pendingOrders", countsByStatus.getOrDefault(Order.OrderStatus.PENDING, 0L));
        stats.put("confirmedOrders", countsByStatus.getOrDefault(Order.OrderStatus.CONFIRMED, 0L));
        stats.put("processingOrders", countsByStatus.getOrDefault(Order.OrderStatus.PROCESSING, 0L));
        stats.put("shippedOrders", countsByStatus.getOrDefault(Order.OrderStatus.SHIPPED, 0L));
        stats.put("deliveredOrders", countsByStatus.getOrDefault(Order.OrderStatus.DELIVERED, 0L));
        stats.put("cancelledOrders", countsByStatus.getOrDefault(Order.OrderStatus.CANCELLED, 0L));
        stats.put("failedOrders", countsByStatus.getOrDefault(Order.OrderStatus.FAILED, 0L));
        return stats;
    }

    // ===================== Authoritative Payment Claim Coordination =====================

    @Transactional
    public OrderDTO.PaymentClaimSummaryDTO acquirePaymentClaim(
            Long orderId,
            Long customerId,
            String attemptId,
            BigDecimal expectedAmount) {
        return acquirePaymentClaim(orderId, customerId, attemptId, expectedAmount, null);
    }

    @Transactional
    public OrderDTO.PaymentClaimSummaryDTO acquirePaymentClaim(
            Long orderId,
            Long customerId,
            String attemptId,
            BigDecimal expectedAmount,
            String expectedCurrency) {
        String normalizedAttempt = attemptId != null ? attemptId.trim() : null;
        if (normalizedAttempt == null || normalizedAttempt.isEmpty()) {
            throw new InvalidRequestException("Attempt identifier is required", "INVALID_ATTEMPT_ID");
        }

        Order order = orderRepository.findByIdForUpdate(orderId)
                .orElseThrow(() -> new ResourceNotFoundException("Order not found with id: " + orderId, "ORDER_NOT_FOUND"));

        if (customerId == null || customerId < 1 || !order.getCustomerId().equals(customerId)) {
            throw new AccessDeniedException("You are not authorized to acquire a payment claim for this order");
        }

        if (expectedCurrency != null && !expectedCurrency.isBlank()) {
            String normalizedExpectedCurrency = expectedCurrency.trim().toUpperCase(Locale.ROOT);
            String orderCurrency = order.getCurrency() != null
                    ? order.getCurrency().trim().toUpperCase(Locale.ROOT)
                    : defaultCurrency;
            if (!normalizedExpectedCurrency.equals(orderCurrency)) {
                throw new OrderStateException(
                        "Claim currency (" + normalizedExpectedCurrency + ") does not match order currency (" + orderCurrency + ")",
                        "CURRENCY_MISMATCH");
            }
        }

        if (order.getOrderStatus() == Order.OrderStatus.CANCELLED) {
            throw new OrderStateException("Cannot acquire payment claim for a cancelled order", "ORDER_CANCELLED");
        }
        if (order.getOrderStatus() == Order.OrderStatus.FAILED) {
            throw new OrderStateException("Cannot acquire payment claim for a failed order", "ORDER_FAILED");
        }
        if (order.getOrderStatus() != Order.OrderStatus.PENDING) {
            throw new OrderStateException(
                    "Order is not eligible for payment in status: " + order.getOrderStatus(),
                    "ORDER_NOT_ELIGIBLE");
        }
        if (order.getFinalAmount() == null || order.getFinalAmount().compareTo(BigDecimal.ZERO) <= 0) {
            throw new ServiceUnavailableException("Order payable total is invalid", "INVALID_ORDER_TOTAL");
        }
        BigDecimal authoritativeTotal = order.getFinalAmount().setScale(2, RoundingMode.HALF_UP);
        if (expectedAmount != null && expectedAmount.setScale(2, RoundingMode.HALF_UP).compareTo(authoritativeTotal) != 0) {
            throw new InvalidRequestException(
                    "Claim amount (" + expectedAmount + ") does not match authoritative order total (" + authoritativeTotal + ")",
                    "AMOUNT_MISMATCH");
        }
        if (order.getInventoryStatus() != Order.InventoryStatus.RESERVED) {
            throw new OrderStateException(
                    "Cannot claim payment before inventory reservations complete (inventoryStatus="
                            + order.getInventoryStatus() + ")",
                    "INVENTORY_NOT_RESERVED");
        }
        if (order.getPaymentStatus() == Order.PaymentStatus.COMPLETED
                || order.getPaymentClaimStatus() == Order.PaymentClaimStatus.COMPLETED) {
            throw new OrderStateException("Order has already been paid", "ORDER_ALREADY_PAID");
        }
        if (order.getPaymentStatus() == Order.PaymentStatus.REFUNDED) {
            throw new OrderStateException("Order has been refunded", "ORDER_REFUNDED");
        }
        if (order.getPaymentStatus() == Order.PaymentStatus.FAILED
                || order.getPaymentClaimStatus() == Order.PaymentClaimStatus.FAILED) {
            throw new OrderStateException(
                    "Order payment has failed; start a new checkout order to pay again",
                    "ORDER_PAYMENT_FAILED");
        }
        if (order.getPaymentClaimStatus() == Order.PaymentClaimStatus.UNKNOWN) {
            throw new OrderStateException(
                    "Previous payment outcome is unconfirmed; reconcile before claiming payment again",
                    "PAYMENT_OUTCOME_UNKNOWN");
        }
        if (order.getPaymentClaimStatus() == Order.PaymentClaimStatus.ACTIVE) {
            if (normalizedAttempt.equals(order.getPaymentClaimAttemptId())) {
                return mapPaymentClaimSummary(order);
            }
            throw new OrderStateException(
                    "Another payment attempt is already active for this order",
                    "PAYMENT_CLAIM_CONFLICT");
        }

        order.setPaymentClaimStatus(Order.PaymentClaimStatus.ACTIVE);
        order.setPaymentClaimAttemptId(normalizedAttempt);
        order.setPaymentClaimUpdatedAt(LocalDateTime.now());
        Order saved = orderRepository.saveAndFlush(order);
        logger.info("Payment claim acquired: orderId={}, attemptId={}", saved.getId(), normalizedAttempt);
        return mapPaymentClaimSummary(saved);
    }

    @Transactional
    public OrderDTO.PaymentClaimSummaryDTO recordPaymentClaimOutcome(
            Long orderId,
            Long customerId,
            String attemptId,
            String outcomeStatus,
            String reason) {
        String normalizedAttempt = attemptId != null ? attemptId.trim() : null;
        String normalizedOutcome = outcomeStatus != null ? outcomeStatus.trim().toUpperCase() : "";
        if (!"UNKNOWN".equals(normalizedOutcome)) {
            throw new InvalidRequestException("Unsupported claim outcome status: " + outcomeStatus, "INVALID_CLAIM_OUTCOME");
        }

        Order order = orderRepository.findByIdForUpdate(orderId)
                .orElseThrow(() -> new ResourceNotFoundException("Order not found with id: " + orderId, "ORDER_NOT_FOUND"));
        if (customerId == null || customerId < 1 || !order.getCustomerId().equals(customerId)) {
            throw new AccessDeniedException("You are not authorized to update this payment claim");
        }
        if (order.getPaymentStatus() == Order.PaymentStatus.COMPLETED
                || order.getPaymentClaimStatus() == Order.PaymentClaimStatus.COMPLETED) {
            throw new OrderStateException("Order is already completed", "ORDER_ALREADY_PAID");
        }
        if (normalizedAttempt == null || !normalizedAttempt.equals(order.getPaymentClaimAttemptId())) {
            throw new OrderStateException("Claim attempt mismatch for order", "PAYMENT_CLAIM_CONFLICT");
        }
        if (order.getPaymentClaimStatus() == Order.PaymentClaimStatus.ACTIVE
                || order.getPaymentClaimStatus() == Order.PaymentClaimStatus.UNKNOWN) {
            order.setPaymentClaimStatus(Order.PaymentClaimStatus.UNKNOWN);
            order.setPaymentClaimUpdatedAt(LocalDateTime.now());
            if (reason != null && !reason.isBlank()) {
                order.setFailureReason(truncateReason(reason.trim()));
            }
            Order saved = orderRepository.saveAndFlush(order);
            logger.warn("Payment claim marked UNKNOWN: orderId={}, attemptId={}", orderId, normalizedAttempt);
            return mapPaymentClaimSummary(saved);
        }
        return mapPaymentClaimSummary(order);
    }

    // ===================== Order Lifecycle & Cancellation =====================

    @Transactional
    public OrderDTO cancelOrder(Long orderId, AuthenticatedUser currentUser) {
        Order order = orderRepository.findByIdForUpdate(orderId)
                .orElseThrow(() -> new ResourceNotFoundException("Order not found with id: " + orderId, "ORDER_NOT_FOUND"));
        enforceOrderOwnership(order, currentUser);

        if (order.getOrderStatus() == Order.OrderStatus.CANCELLED) {
            return mapOrderToDTO(order);
        }

        assertEligibleForUnpaidCancellation(order);

        order.setOrderStatus(Order.OrderStatus.CANCELLED);
        List<OrderOutboxEvent> outboxEvents = new ArrayList<>();
        outboxEvents.addAll(enqueueOrderStatusEvent(order, "ORDER_CANCELLED", null));
        outboxEvents.addAll(releaseOrderInventoryViaOutbox(order));

        Order saved = orderRepository.save(order);
        dispatchOutboxAfterCommit(outboxEvents);
        logger.info("Order cancelled: orderNumber={}, customerId={}", saved.getOrderNumber(), saved.getCustomerId());
        return mapOrderToDTO(saved);
    }

    @Transactional(readOnly = true)
    public OrderDTO getInternalOrderSummary(Long orderId) {
        Order order = orderRepository.findWithItemsById(orderId)
                .orElseThrow(() -> new ResourceNotFoundException("Order not found with id: " + orderId, "ORDER_NOT_FOUND"));
        return mapOrderToDTO(order);
    }

    public OrderDTO updateOrderStatus(Long orderId, Order.OrderStatus newStatus) {
        if (newStatus == null) {
            throw new InvalidRequestException("Order status is required", "INVALID_STATUS");
        }

        if (!isFulfillmentStatus(newStatus) || paymentClient == null) {
            return transactionTemplate.execute(status -> {
                Order order = orderRepository.findByIdForUpdate(orderId)
                        .orElseThrow(() -> new ResourceNotFoundException("Order not found with id: " + orderId, "ORDER_NOT_FOUND"));

                if (newStatus == Order.OrderStatus.CANCELLED || newStatus == Order.OrderStatus.FAILED) {
                    assertEligibleForUnpaidCancellation(order);
                }

                assertAllowedTransition(order, newStatus);
                if (isFulfillmentStatus(newStatus)) {
                    assertLocalFulfillmentPreconditions(order, newStatus);
                }

                order.setOrderStatus(newStatus);
                List<OrderOutboxEvent> outboxEvents = new ArrayList<>();
                outboxEvents.addAll(enqueueOrderStatusEvent(order, "ORDER_" + newStatus.name(), null));
                if (newStatus == Order.OrderStatus.CANCELLED || newStatus == Order.OrderStatus.FAILED) {
                    outboxEvents.addAll(releaseOrderInventoryViaOutbox(order));
                }

                Order saved = orderRepository.save(order);
                dispatchOutboxAfterCommit(outboxEvents);
                logger.info("Order status updated: orderNumber={}, newStatus={}", saved.getOrderNumber(), newStatus);
                return mapOrderToDTO(saved);
            });
        }

        // Coordinated fulfillment path: never hold orders row lock across HTTP calls to Payment Service.
        String fenceToken = UUID.randomUUID().toString();
        Order.OrderStatus expectedFromStatus = transactionTemplate.execute(status -> {
            Order order = orderRepository.findByIdForUpdate(orderId)
                    .orElseThrow(() -> new ResourceNotFoundException("Order not found with id: " + orderId, "ORDER_NOT_FOUND"));
            if (order.getFulfillmentFenceToken() != null && !order.getFulfillmentFenceToken().isBlank()) {
                throw new OrderStateException(
                        "Another fulfillment transition is unresolved or in progress for this order",
                        "CONCURRENT_FULFILLMENT_IN_PROGRESS");
            }
            assertAllowedTransition(order, newStatus);
            assertLocalFulfillmentPreconditions(order, newStatus);
            order.setFulfillmentFenceToken(fenceToken);
            orderRepository.saveAndFlush(order);
            return order.getOrderStatus();
        });

        long fenceAcquiredAtMs = clock.millis();
        InternalPaymentSummaryResponse summary;
        try {
            summary = paymentClient.authorizeFulfillment(orderId, fenceToken);
        } catch (RuntimeException ex) {
            clearOrderFulfillmentFenceSafely(orderId, fenceToken);
            throw ex;
        }

        try {
            assertPaymentSummaryAllowsFulfillment(summary);
        } catch (RuntimeException ex) {
            clearOrderFulfillmentFenceSafely(orderId, fenceToken);
            paymentClient.releaseFulfillmentSafely(orderId, fenceToken, false);
            throw ex;
        }

        if ((clock.millis() - fenceAcquiredAtMs) > 15_000L) {
            clearOrderFulfillmentFenceSafely(orderId, fenceToken);
            paymentClient.releaseFulfillmentSafely(orderId, fenceToken, false);
            throw new ServiceUnavailableException(
                    "Payment fulfillment authorization fence expired before commit; retry status transition",
                    "PAYMENT_VERIFICATION_UNAVAILABLE");
        }

        java.util.concurrent.atomic.AtomicBoolean definitivelyAbortedBeforeCommit = new java.util.concurrent.atomic.AtomicBoolean(false);
        OrderDTO result;
        try {
            result = transactionTemplate.execute(status -> {
                Order order = orderRepository.findByIdForUpdate(orderId)
                        .orElseThrow(() -> new ResourceNotFoundException("Order not found with id: " + orderId, "ORDER_NOT_FOUND"));
                if (!fenceToken.equals(order.getFulfillmentFenceToken())) {
                    definitivelyAbortedBeforeCommit.set(true);
                    throw new OrderStateException(
                            "Order fulfillment authorization was superseded or cleared before commit",
                            "ORDER_CONCURRENTLY_MODIFIED");
                }
                if (order.getOrderStatus() != expectedFromStatus) {
                    definitivelyAbortedBeforeCommit.set(true);
                    throw new OrderStateException(
                            "Order status changed concurrently while coordinating payment fulfillment check",
                            "ORDER_CONCURRENTLY_MODIFIED");
                }
                if ((clock.millis() - fenceAcquiredAtMs) > 15_000L) {
                    definitivelyAbortedBeforeCommit.set(true);
                    throw new ServiceUnavailableException(
                            "Payment fulfillment authorization fence expired while awaiting order commit; retry status transition",
                            "PAYMENT_VERIFICATION_UNAVAILABLE");
                }
                try {
                    assertAllowedTransition(order, newStatus);
                    assertLocalFulfillmentPreconditions(order, newStatus);
                } catch (RuntimeException ex) {
                    definitivelyAbortedBeforeCommit.set(true);
                    throw ex;
                }

                order.setFulfillmentFenceToken(null);
                order.setOrderStatus(newStatus);
                List<OrderOutboxEvent> outboxEvents = new ArrayList<>();
                outboxEvents.addAll(enqueueOrderStatusEvent(order, "ORDER_" + newStatus.name(), null));

                Order saved = orderRepository.saveAndFlush(order);
                dispatchOutboxAfterCommit(outboxEvents);
                logger.info("Order status updated: orderNumber={}, newStatus={}", saved.getOrderNumber(), newStatus);
                return mapOrderToDTO(saved);
            });
        } catch (RuntimeException ex) {
            if (definitivelyAbortedBeforeCommit.get()) {
                clearOrderFulfillmentFenceSafely(orderId, fenceToken);
                paymentClient.releaseFulfillmentSafely(orderId, fenceToken, false);
            }
            // Uncertain commit outcome: retain fail-closed fences on both Order & Payment until reconciliation.
            throw ex;
        }

        paymentClient.releaseFulfillmentSafely(orderId, fenceToken, true);
        return result;
    }

    private void clearOrderFulfillmentFenceSafely(Long orderId, String fenceToken) {
        if (orderId == null || fenceToken == null || fenceToken.isBlank()) {
            return;
        }
        try {
            requiresNewTransactionTemplate.executeWithoutResult(status ->
                    orderRepository.findByIdForUpdate(orderId).ifPresent(order -> {
                        if (fenceToken.equals(order.getFulfillmentFenceToken())) {
                            order.setFulfillmentFenceToken(null);
                            orderRepository.save(order);
                        }
                    }));
        } catch (Exception ex) {
            logger.debug("Best-effort order fulfillment fence cleanup failed for orderId={}: {}", orderId, ex.getMessage());
        }
    }

    private void assertAllowedTransition(Order order, Order.OrderStatus newStatus) {
        Set<Order.OrderStatus> allowed = ALLOWED_TRANSITIONS.getOrDefault(order.getOrderStatus(), Set.of());
        if (!allowed.contains(newStatus)) {
            if (newStatus == Order.OrderStatus.CANCELLED
                    && (order.getOrderStatus() == Order.OrderStatus.CONFIRMED
                    || order.getOrderStatus() == Order.OrderStatus.PROCESSING)) {
                throw new OrderStateException(
                        "Paid orders cannot be cancelled directly without a verified refund workflow",
                        "PAID_ORDER_CANNOT_BE_CANCELLED");
            }
            throw new OrderStateException(
                    String.format("Invalid order status transition from %s to %s", order.getOrderStatus(), newStatus),
                    "INVALID_STATE_TRANSITION");
        }
    }

    // ===================== Kafka Event Reconciliation =====================

    /**
     * Records a successful per-product reservation from Inventory Service.
     * If the order has already been cancelled or failed (late event race), triggers immediate
     * {@code ORDER_CANCELLED} compensation rather than leaving orphaned reserved stock.
     */
    @Transactional
    public void handleInventoryReserved(Long orderId, Long productId, Integer quantity) {
        Order order = orderRepository.findByIdForUpdate(orderId).orElse(null);
        if (order == null) {
            logger.warn("Ignoring INVENTORY_RESERVED for unknown orderId={}", orderId);
            return;
        }

        OrderItem item = findOrderItem(order, productId);
        if (item == null) {
            logger.warn("Ignoring INVENTORY_RESERVED for orderId={} with unknown productId={}", orderId, productId);
            return;
        }
        if (quantity != null && (quantity <= 0 || !quantity.equals(item.getQuantity()))) {
            logger.warn("Ignoring INVENTORY_RESERVED with invalid/contradictory quantity: orderId={}, productId={}, expected={}, actual={}",
                    orderId, productId, item.getQuantity(), quantity);
            return;
        }

        if (order.getOrderStatus() == Order.OrderStatus.CANCELLED
                || order.getOrderStatus() == Order.OrderStatus.FAILED) {
            if (item.getReservationStatus() == OrderItem.ReservationStatus.RELEASED
                    || item.getReservationStatus() == OrderItem.ReservationStatus.CONFIRMED
                    || item.getReservationStatus() == OrderItem.ReservationStatus.RESERVED) {
                logger.debug("Ignoring late/duplicate INVENTORY_RESERVED for terminated orderId={}, productId={}, itemStatus={}",
                        orderId, productId, item.getReservationStatus());
                return;
            }
            logger.info("Compensating late INVENTORY_RESERVED for terminated orderId={}, productId={}", orderId, productId);
            List<OrderOutboxEvent> compEvents = enqueueOrderCancelledEvent(
                    order.getId(), order.getOrderNumber(), order.getCustomerId(),
                    item.getProductId(), item.getQuantity());
            // Reflect active reservation honestly until Inventory Service confirms INVENTORY_RELEASED.
            item.setReservationStatus(OrderItem.ReservationStatus.RESERVED);
            recomputeInventoryStatusAfterTermination(order);
            orderRepository.save(order);
            dispatchOutboxAfterCommit(compEvents);
            return;
        }

        if (item.getReservationStatus() == OrderItem.ReservationStatus.RESERVED
                || item.getReservationStatus() == OrderItem.ReservationStatus.CONFIRMED) {
            logger.debug("Ignoring duplicate INVENTORY_RESERVED for orderId={}, productId={}", orderId, productId);
            return;
        }

        item.setReservationStatus(OrderItem.ReservationStatus.RESERVED);
        boolean allReserved = order.getItems().stream()
                .allMatch(i -> i.getReservationStatus() == OrderItem.ReservationStatus.RESERVED
                        || i.getReservationStatus() == OrderItem.ReservationStatus.CONFIRMED);
        order.setInventoryStatus(allReserved
                ? Order.InventoryStatus.RESERVED
                : Order.InventoryStatus.PARTIALLY_RESERVED);

        orderRepository.save(order);
        logger.info("Inventory reserved recorded: orderId={}, productId={}, orderInventoryStatus={}",
                orderId, productId, order.getInventoryStatus());
    }

    /**
     * Marks an order {@code FAILED} when any product fails stock reservation and compensates
     * sibling items that had already been reserved.
     */
    @Transactional
    public void handleInventoryFailed(Long orderId, Long productId, String reason) {
        Order order = orderRepository.findByIdForUpdate(orderId).orElse(null);
        if (order == null) {
            logger.warn("Ignoring INVENTORY_FAILED for unknown orderId={}", orderId);
            return;
        }

        OrderItem failedItem = findOrderItem(order, productId);
        if (failedItem != null
                && failedItem.getReservationStatus() != OrderItem.ReservationStatus.CONFIRMED
                && failedItem.getReservationStatus() != OrderItem.ReservationStatus.RELEASED) {
            failedItem.setReservationStatus(OrderItem.ReservationStatus.FAILED);
        }

        if (order.getPaymentStatus() == Order.PaymentStatus.COMPLETED
                || order.getPaymentClaimStatus() == Order.PaymentClaimStatus.COMPLETED) {
            logger.warn("Inventory reservation failure arrived on paid orderId={}; flagging reconciliation without failing payment",
                    orderId);
            order.setReconciliationStatus(Order.ReconciliationStatus.INVENTORY_RECONCILIATION_REQUIRED);
            order.setFailureReason(truncateReason(reason != null ? reason : "Inventory failure after payment"));
            orderRepository.save(order);
            return;
        }

        boolean alreadyTerminated = order.getOrderStatus() == Order.OrderStatus.CANCELLED
                || order.getOrderStatus() == Order.OrderStatus.FAILED;

        if (order.getOrderStatus() == Order.OrderStatus.PENDING
                || order.getOrderStatus() == Order.OrderStatus.CONFIRMED) {
            order.setOrderStatus(Order.OrderStatus.FAILED);
            order.setFailureReason(truncateReason(reason != null ? reason : "Inventory reservation failed"));
        }

        // Release any sibling items that succeeded or are still awaiting reservation when this failure terminates the order.
        List<OrderOutboxEvent> compEvents = new ArrayList<>();
        if (!alreadyTerminated) {
            for (OrderItem sibling : order.getItems()) {
                if (!sibling.getProductId().equals(productId)
                        && (sibling.getReservationStatus() == OrderItem.ReservationStatus.RESERVED
                        || sibling.getReservationStatus() == OrderItem.ReservationStatus.PENDING)) {
                    compEvents.addAll(enqueueOrderCancelledEvent(
                            order.getId(), order.getOrderNumber(), order.getCustomerId(),
                            sibling.getProductId(), sibling.getQuantity()));
                }
            }
        }

        recomputeInventoryStatusAfterTermination(order);

        orderRepository.save(order);
        dispatchOutboxAfterCommit(compEvents);
        logger.warn("Inventory failure reconciled: orderId={}, productId={}, orderStatus={}",
                orderId, productId, order.getOrderStatus());
    }

    @Transactional
    public void handleInventoryReleased(Long orderId, Long productId) {
        handleInventoryReleased(orderId, productId, null);
    }

    /**
     * Settles an order item and recomputes order inventory status upon authoritative
     * {@code INVENTORY_RELEASED} confirmation.
     *
     * <p>Accepts {@code releasedQuantity == 0} strictly for unreserved ({@code PENDING})
     * pre-reservation cancellations and rejects negative, contradictory, or non-terminated
     * order release events so malformed payloads cannot settle unrelated items.</p>
     */
    @Transactional
    public void handleInventoryReleased(Long orderId, Long productId, Integer releasedQuantity) {
        if (orderId == null || orderId <= 0 || productId == null || productId <= 0) {
            logger.warn("Ignoring INVENTORY_RELEASED with invalid identifiers: orderId={}, productId={}", orderId, productId);
            return;
        }
        if (releasedQuantity != null && releasedQuantity < 0) {
            logger.warn("Ignoring INVENTORY_RELEASED with negative releasedQuantity={}: orderId={}, productId={}",
                    releasedQuantity, orderId, productId);
            return;
        }

        Order order = orderRepository.findByIdForUpdate(orderId).orElse(null);
        if (order == null) {
            logger.warn("Ignoring INVENTORY_RELEASED for unknown orderId={}", orderId);
            return;
        }
        if (order.getOrderStatus() != Order.OrderStatus.CANCELLED
                && order.getOrderStatus() != Order.OrderStatus.FAILED) {
            logger.warn("Ignoring INVENTORY_RELEASED for non-terminated orderId={}, status={}",
                    orderId, order.getOrderStatus());
            return;
        }

        OrderItem item = findOrderItem(order, productId);
        if (item == null) {
            logger.warn("Ignoring INVENTORY_RELEASED for orderId={} with unknown productId={}", orderId, productId);
            return;
        }
        if (item.getReservationStatus() == OrderItem.ReservationStatus.CONFIRMED) {
            logger.warn("Ignoring late INVENTORY_RELEASED for already confirmed orderId={}, productId={}",
                    orderId, productId);
            return;
        }
        if (item.getReservationStatus() == OrderItem.ReservationStatus.FAILED) {
            logger.debug("Ignoring INVENTORY_RELEASED for already FAILED orderId={}, productId={}",
                    orderId, productId);
            recomputeInventoryStatusAfterTermination(order);
            orderRepository.save(order);
            return;
        }
        if (item.getReservationStatus() == OrderItem.ReservationStatus.RELEASED) {
            logger.debug("Ignoring idempotent INVENTORY_RELEASED replay for orderId={}, productId={}, releasedQuantity={}",
                    orderId, productId, releasedQuantity);
            return;
        }

        if (releasedQuantity != null) {
            if (releasedQuantity == 0) {
                if (item.getReservationStatus() == OrderItem.ReservationStatus.RESERVED) {
                    logger.warn("Ignoring contradictory zero-quantity INVENTORY_RELEASED for already RESERVED item: orderId={}, productId={}",
                            orderId, productId);
                    return;
                }
            } else if (!releasedQuantity.equals(item.getQuantity())) {
                logger.warn("Ignoring INVENTORY_RELEASED with contradictory quantity: orderId={}, productId={}, expected={}, actual={}",
                        orderId, productId, item.getQuantity(), releasedQuantity);
                return;
            }
        }

        item.setReservationStatus(OrderItem.ReservationStatus.RELEASED);
        recomputeInventoryStatusAfterTermination(order);
        orderRepository.save(order);
        logger.info("Inventory release confirmed: orderId={}, productId={}, releasedQuantity={}",
                orderId, productId, releasedQuantity);
    }

    @Transactional
    public void handleInventoryDeducted(Long orderId, Long productId) {
        Order order = orderRepository.findByIdForUpdate(orderId).orElse(null);
        if (order == null) {
            return;
        }
        OrderItem item = findOrderItem(order, productId);
        if (item != null && item.getReservationStatus() != OrderItem.ReservationStatus.RELEASED) {
            item.setReservationStatus(OrderItem.ReservationStatus.CONFIRMED);
            boolean allConfirmed = !order.getItems().isEmpty() && order.getItems().stream()
                    .allMatch(i -> i.getReservationStatus() == OrderItem.ReservationStatus.CONFIRMED);
            boolean anyConfirmed = order.getItems().stream()
                    .anyMatch(i -> i.getReservationStatus() == OrderItem.ReservationStatus.CONFIRMED);
            if (allConfirmed) {
                order.setInventoryStatus(Order.InventoryStatus.CONFIRMED);
                if (order.getReconciliationStatus() == Order.ReconciliationStatus.INVENTORY_RECONCILIATION_REQUIRED) {
                    order.setReconciliationStatus(Order.ReconciliationStatus.NONE);
                }
            } else if (anyConfirmed) {
                order.setInventoryStatus(Order.InventoryStatus.PARTIALLY_CONFIRMED);
            }
            orderRepository.save(order);
            logger.info("Inventory deduction recorded: orderId={}, productId={}, inventoryStatus={}",
                    orderId, productId, order.getInventoryStatus());
        }
    }

    @Transactional
    public void handleInventoryDeductionFailed(Long orderId, Long productId, String reason) {
        Order order = orderRepository.findByIdForUpdate(orderId).orElse(null);
        if (order == null) {
            logger.warn("Ignoring INVENTORY_DEDUCTION_FAILED for unknown orderId={}", orderId);
            return;
        }
        order.setReconciliationStatus(Order.ReconciliationStatus.INVENTORY_RECONCILIATION_REQUIRED);
        if (reason != null && !reason.isBlank()) {
            order.setFailureReason(truncateReason("Inventory deduction failed for product " + productId + ": " + reason));
        }
        orderRepository.save(order);
        logger.error("Inventory deduction reconciliation required: orderId={}, productId={}, reason={}",
                orderId, productId, reason);
    }

    @Transactional
    public void handlePaymentCompleted(Long orderId, String paymentReference, BigDecimal amount) {
        handlePaymentCompleted(orderId, paymentReference, amount, null);
    }

    /**
     * Completes payment and confirms the order once payment succeeds, attempt identity
     * matches (if claimed), all inventory reservations are ready, and paid amount matches {@code finalAmount}.
     */
    @Transactional
    public void handlePaymentCompleted(Long orderId, String paymentReference, BigDecimal amount, String attemptId) {
        Order order = orderRepository.findByIdForUpdate(orderId).orElse(null);
        if (order == null) {
            logger.warn("Ignoring PAYMENT_COMPLETED for unknown orderId={}", orderId);
            return;
        }

        if (order.getPaymentStatus() == Order.PaymentStatus.COMPLETED) {
            logger.debug("Ignoring duplicate PAYMENT_COMPLETED for orderId={}", orderId);
            return;
        }

        if (attemptId != null && !attemptId.isBlank()
                && order.getPaymentClaimAttemptId() != null
                && !attemptId.trim().equals(order.getPaymentClaimAttemptId())) {
            logger.warn("Ignoring PAYMENT_COMPLETED for mismatched attemptId={} on orderId={} (expected={})",
                    attemptId, orderId, order.getPaymentClaimAttemptId());
            return;
        }

        if (order.getOrderStatus() == Order.OrderStatus.CANCELLED
                || order.getOrderStatus() == Order.OrderStatus.FAILED) {
            logger.warn("Rejected PAYMENT_COMPLETED for terminated orderId={} status={}", orderId, order.getOrderStatus());
            return;
        }

        if (amount == null || order.getFinalAmount().compareTo(amount.setScale(2, RoundingMode.HALF_UP)) != 0) {
            logger.error("Rejected PAYMENT_COMPLETED due to amount mismatch for orderId={}: expected={}, actual={}",
                    orderId, order.getFinalAmount(), amount);
            order.setFailureReason("Payment amount mismatch detected");
            orderRepository.save(order);
            return;
        }

        if (order.getInventoryStatus() != Order.InventoryStatus.RESERVED) {
            logger.warn("Deferred confirmation for orderId={}: inventoryStatus is {} instead of RESERVED",
                    orderId, order.getInventoryStatus());
            return;
        }

        order.setPaymentStatus(Order.PaymentStatus.COMPLETED);
        order.setPaymentClaimStatus(Order.PaymentClaimStatus.COMPLETED);
        if (attemptId != null && !attemptId.isBlank() && order.getPaymentClaimAttemptId() == null) {
            order.setPaymentClaimAttemptId(attemptId.trim());
        }
        order.setPaymentClaimUpdatedAt(LocalDateTime.now());
        order.setOrderStatus(Order.OrderStatus.CONFIRMED);
        order.setFailureReason(null);
        List<OrderOutboxEvent> outboxEvents = enqueueOrderStatusEvent(order, "ORDER_CONFIRMED", paymentReference);
        Order saved = orderRepository.save(order);

        dispatchOutboxAfterCommit(outboxEvents);
        logger.info("Order confirmed after payment: orderId={}, ref={}", orderId, paymentReference);
    }

    @Transactional
    public void handlePaymentFailed(Long orderId, String paymentReference, String failureReason) {
        handlePaymentFailed(orderId, paymentReference, failureReason, null);
    }

    /**
     * Marks an unpaid order terminally {@code FAILED} on definitive payment failure and compensates
     * reserved inventory, ignoring late/stale events against completed orders or mismatched attempts.
     */
    @Transactional
    public void handlePaymentFailed(Long orderId, String paymentReference, String failureReason, String attemptId) {
        Order order = orderRepository.findByIdForUpdate(orderId).orElse(null);
        if (order == null) {
            logger.warn("Ignoring PAYMENT_FAILED for unknown orderId={}", orderId);
            return;
        }

        if (order.getPaymentStatus() == Order.PaymentStatus.COMPLETED
                || order.getPaymentClaimStatus() == Order.PaymentClaimStatus.COMPLETED) {
            logger.warn("Ignoring delayed PAYMENT_FAILED for already paid orderId={}", orderId);
            return;
        }

        if (order.getOrderStatus() == Order.OrderStatus.CONFIRMED
                || order.getOrderStatus() == Order.OrderStatus.PROCESSING
                || order.getOrderStatus() == Order.OrderStatus.SHIPPED
                || order.getOrderStatus() == Order.OrderStatus.OUT_FOR_DELIVERY
                || order.getOrderStatus() == Order.OrderStatus.DELIVERED) {
            logger.warn("Ignoring PAYMENT_FAILED for progressed orderId={} status={}", orderId, order.getOrderStatus());
            return;
        }

        if (attemptId != null && !attemptId.isBlank()
                && order.getPaymentClaimAttemptId() != null
                && !attemptId.trim().equals(order.getPaymentClaimAttemptId())) {
            logger.warn("Ignoring stale PAYMENT_FAILED for mismatched attemptId={} on orderId={} (expected={})",
                    attemptId, orderId, order.getPaymentClaimAttemptId());
            return;
        }

        order.setPaymentStatus(Order.PaymentStatus.FAILED);
        order.setPaymentClaimStatus(Order.PaymentClaimStatus.FAILED);
        order.setPaymentClaimUpdatedAt(LocalDateTime.now());
        boolean alreadyTerminated = order.getOrderStatus() == Order.OrderStatus.CANCELLED
                || order.getOrderStatus() == Order.OrderStatus.FAILED;
        if (!alreadyTerminated) {
            order.setOrderStatus(Order.OrderStatus.FAILED);
        }
        order.setFailureReason(truncateReason(failureReason != null ? failureReason : "Payment failed"));

        // Avoid queueing duplicate ORDER_CANCELLED outbox events when an order was already cancelled.
        List<OrderOutboxEvent> outboxEvents = alreadyTerminated
                ? List.of()
                : releaseOrderInventoryViaOutbox(order);
        orderRepository.save(order);
        dispatchOutboxAfterCommit(outboxEvents);
        logger.warn("Order marked terminally failed after payment rejection: orderId={}, ref={}", orderId, paymentReference);
    }

    // ===================== Helpers =====================

    private CatalogProductResponse verifyActiveCatalogProduct(Long productId) {
        CatalogProductResponse product = catalogClient.getProductById(productId);
        if (!"ACTIVE".equalsIgnoreCase(product.getStatus())) {
            throw new InvalidRequestException(
                    "Product is not active and cannot be ordered: " + product.getName(),
                    "PRODUCT_INACTIVE");
        }
        return product;
    }

    private void verifyStockAvailable(Long productId, int quantity, String productName) {
        if (!inventoryClient.checkAvailability(productId, quantity)) {
            throw new InsufficientInventoryException(
                    "Insufficient stock available for product: " + productName);
        }
    }

    private BigDecimal resolveAuthoritativePrice(CatalogProductResponse product) {
        BigDecimal authoritative = product.getFinalPrice() != null ? product.getFinalPrice() : product.getPrice();
        if (authoritative == null || authoritative.compareTo(BigDecimal.ZERO) <= 0) {
            throw new ServiceUnavailableException(
                    "Catalog service returned an invalid product price",
                    "CATALOG_INVALID_PRICE");
        }
        return authoritative.setScale(2, RoundingMode.HALF_UP);
    }

    private Map<Long, Integer> resolveReplayQuantities(
            Long customerId,
            OrderDTO.CreateOrderRequest request,
            boolean fromCart,
            Order existingOrder) {
        if (!fromCart) {
            return consolidateOrderItems(customerId, request, false, defaultCurrency);
        }
        Optional<Cart> cartOpt = cartRepository.findByCustomerId(customerId);
        if (cartOpt.isPresent() && !cartOpt.get().getItems().isEmpty()) {
            String orderCurrency = existingOrder.getCurrency() != null
                    ? existingOrder.getCurrency().trim().toUpperCase(Locale.ROOT)
                    : defaultCurrency;
            return consolidateOrderItems(customerId, request, true, orderCurrency);
        }
        // When a cart-based checkout is retried after the initial request cleared the cart,
        // derive item quantities from the persisted order lines while still verifying address/new cart items.
        Map<Long, Integer> existingQuantities = new TreeMap<>();
        for (OrderItem item : existingOrder.getItems()) {
            existingQuantities.merge(item.getProductId(), item.getQuantity(), Integer::sum);
        }
        return existingQuantities;
    }

    private Map<Long, Integer> consolidateOrderItems(
            Long customerId,
            OrderDTO.CreateOrderRequest request,
            boolean fromCart,
            String expectedCartCurrency) {
        Map<Long, Integer> consolidated = new TreeMap<>();
        if (!fromCart) {
            for (OrderDTO.OrderItemRequest item : request.getItems()) {
                int merged = consolidated.merge(item.getProductId(), item.getQuantity(), Integer::sum);
                if (merged > MAX_ITEM_QUANTITY) {
                    throw new InvalidRequestException(
                            "Combined quantity for product " + item.getProductId() + " cannot exceed " + MAX_ITEM_QUANTITY,
                            "QUANTITY_LIMIT_EXCEEDED");
                }
            }
            return consolidated;
        }

        Cart cart = cartRepository.findByCustomerId(customerId)
                .orElseThrow(() -> new InvalidRequestException("Cart is empty and no items were provided", "EMPTY_CART"));
        if (cart.getItems().isEmpty()) {
            throw new InvalidRequestException("Cart is empty and no items were provided", "EMPTY_CART");
        }
        String cartCurrency = cart.getCurrency() != null
                ? cart.getCurrency().trim().toUpperCase(Locale.ROOT)
                : expectedCartCurrency;
        if (!expectedCartCurrency.equals(cartCurrency)) {
            throw new OrderStateException(
                    "Cart currency (" + cartCurrency + ") does not match checkout currency (" + expectedCartCurrency + ")",
                    "CURRENCY_MISMATCH");
        }
        for (CartItem item : cart.getItems()) {
            int merged = consolidated.merge(item.getProductId(), item.getQuantity(), Integer::sum);
            if (merged > MAX_ITEM_QUANTITY) {
                throw new InvalidRequestException(
                        "Combined quantity for product " + item.getProductId() + " cannot exceed " + MAX_ITEM_QUANTITY,
                        "QUANTITY_LIMIT_EXCEEDED");
            }
        }
        return consolidated;
    }

    private String resolveIdempotencyKey(String headerKey, String bodyKey) {
        String h = (headerKey != null && !headerKey.isBlank()) ? headerKey.trim() : null;
        String b = (bodyKey != null && !bodyKey.isBlank()) ? bodyKey.trim() : null;
        if (h != null && b != null && !h.equals(b)) {
            throw new InvalidRequestException(
                    "Conflicting idempotency keys provided in header and body",
                    "CONFLICTING_IDEMPOTENCY_KEY");
        }
        String effective = h != null ? h : b;
        if (effective != null && effective.length() > 128) {
            throw new InvalidRequestException("Idempotency key must not exceed 128 characters", "INVALID_IDEMPOTENCY_KEY");
        }
        return effective;
    }

    private String computeRequestHash(String shippingAddress, Map<Long, Integer> consolidatedQuantities) {
        StringBuilder canonical = new StringBuilder(shippingAddress).append('|');
        consolidatedQuantities.forEach((productId, qty) ->
                canonical.append(productId).append(':').append(qty).append(';'));
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256")
                    .digest(canonical.toString().getBytes(StandardCharsets.UTF_8));
            return HexFormat.of().formatHex(digest);
        } catch (NoSuchAlgorithmException ex) {
            throw new IllegalStateException("SHA-256 algorithm unavailable", ex);
        }
    }

    private void assertEligibleForUnpaidCancellation(Order order) {
        if (order.getPaymentStatus() == Order.PaymentStatus.COMPLETED
                || order.getPaymentClaimStatus() == Order.PaymentClaimStatus.COMPLETED) {
            throw new OrderStateException(
                    "Paid orders cannot be cancelled directly without a verified refund workflow",
                    "PAID_ORDER_CANNOT_BE_CANCELLED");
        }
        if (order.getPaymentStatus() == Order.PaymentStatus.REFUNDED) {
            throw new OrderStateException("Refunded orders cannot be cancelled", "ORDER_ALREADY_REFUNDED");
        }
        if (order.getPaymentClaimStatus() == Order.PaymentClaimStatus.ACTIVE) {
            throw new OrderStateException(
                    "Cannot cancel order while a payment attempt is active",
                    "PAYMENT_CLAIM_ACTIVE");
        }
        if (order.getPaymentClaimStatus() == Order.PaymentClaimStatus.UNKNOWN) {
            throw new OrderStateException(
                    "Cannot cancel order while a payment outcome is unconfirmed; reconcile payment first",
                    "PAYMENT_OUTCOME_UNKNOWN");
        }
        if (order.getInventoryStatus() == Order.InventoryStatus.CONFIRMED
                || order.getInventoryStatus() == Order.InventoryStatus.PARTIALLY_CONFIRMED) {
            throw new OrderStateException(
                    "Cannot cancel order after inventory has been permanently deducted",
                    "INVENTORY_ALREADY_CONSUMED");
        }
        if (order.getOrderStatus() != Order.OrderStatus.PENDING) {
            throw new OrderStateException(
                    "Cannot cancel order in status: " + order.getOrderStatus(),
                    "ORDER_CANNOT_BE_CANCELLED");
        }
    }

    private boolean isFulfillmentStatus(Order.OrderStatus status) {
        return status == Order.OrderStatus.CONFIRMED
                || status == Order.OrderStatus.PROCESSING
                || status == Order.OrderStatus.SHIPPED
                || status == Order.OrderStatus.OUT_FOR_DELIVERY
                || status == Order.OrderStatus.DELIVERED;
    }

    private void assertLocalFulfillmentPreconditions(Order order, Order.OrderStatus newStatus) {
        if (order.getReconciliationStatus() == Order.ReconciliationStatus.INVENTORY_RECONCILIATION_REQUIRED) {
            throw new OrderStateException(
                    "Order requires inventory reconciliation before fulfillment progression",
                    "INVENTORY_RECONCILIATION_REQUIRED");
        }
        if (order.getPaymentStatus() == Order.PaymentStatus.REFUNDED) {
            throw new OrderStateException(
                    "Cannot advance fulfillment after payment refund",
                    "ORDER_PRECONDITION_NOT_MET");
        }
        if (order.getPaymentStatus() != Order.PaymentStatus.COMPLETED) {
            throw new OrderStateException(
                    newStatus == Order.OrderStatus.CONFIRMED
                            ? "Cannot confirm order before inventory is reserved and payment is completed"
                            : "Cannot advance order without completed payment",
                    "ORDER_PRECONDITION_NOT_MET");
        }
        if (order.getPaymentClaimStatus() == Order.PaymentClaimStatus.ACTIVE
                || order.getPaymentClaimStatus() == Order.PaymentClaimStatus.UNKNOWN) {
            throw new OrderStateException(
                    "Cannot advance order while payment outcome is unconfirmed",
                    "ORDER_PRECONDITION_NOT_MET");
        }
        if (newStatus == Order.OrderStatus.CONFIRMED) {
            if (order.getInventoryStatus() != Order.InventoryStatus.RESERVED) {
                throw new OrderStateException(
                        "Cannot confirm order before inventory is reserved and payment is completed",
                        "ORDER_PRECONDITION_NOT_MET");
            }
            return;
        }
        if (order.getInventoryStatus() != Order.InventoryStatus.CONFIRMED) {
            throw new OrderStateException(
                    "Waiting for inventory confirmation before advancing fulfillment (inventoryStatus="
                            + order.getInventoryStatus() + ")",
                    "ORDER_PRECONDITION_NOT_MET");
        }
    }

    private void assertPaymentSummaryAllowsFulfillment(InternalPaymentSummaryResponse summary) {
        if (summary == null || summary.getStatus() == null || summary.getStatus().isBlank()) {
            throw new ServiceUnavailableException(
                    "Payment service returned an incomplete payment summary",
                    "PAYMENT_VERIFICATION_UNAVAILABLE");
        }
        String authoritativeStatus = summary.getStatus().trim().toUpperCase(java.util.Locale.ROOT);
        if ("REFUNDED".equals(authoritativeStatus)) {
            throw new OrderStateException(
                    "Cannot advance fulfillment after payment has been refunded",
                    "PAYMENT_REFUND_BLOCKS_FULFILLMENT");
        }
        if ("REFUND_PENDING".equals(authoritativeStatus) || summary.hasPendingRefund()) {
            throw new OrderStateException(
                    "Cannot advance fulfillment while a payment refund is pending",
                    "PAYMENT_REFUND_BLOCKS_FULFILLMENT");
        }
    }

    private List<OrderOutboxEvent> releaseOrderInventoryViaOutbox(Order order) {
        List<OrderOutboxEvent> queued = new ArrayList<>();
        for (OrderItem item : order.getItems()) {
            if (item.getReservationStatus() == OrderItem.ReservationStatus.RESERVED
                    || item.getReservationStatus() == OrderItem.ReservationStatus.PENDING) {
                queued.addAll(enqueueOrderCancelledEvent(
                        order.getId(), order.getOrderNumber(), order.getCustomerId(),
                        item.getProductId(), item.getQuantity()));
            }
        }
        // Keep PENDING/RESERVED item statuses until authoritative INVENTORY_RELEASED or
        // INVENTORY_FAILED confirmation settles from Inventory Service.
        recomputeInventoryStatusAfterTermination(order);
        return queued;
    }

    private List<OrderOutboxEvent> enqueueOrderCancelledEvent(
            Long orderId,
            String orderNumber,
            Long customerId,
            Long productId,
            Integer quantity) {
        if (orderOutboxService == null) {
            orderEventProducer.publishOrderCancelled(orderId, orderNumber, customerId, productId, quantity);
            return List.of();
        }
        String eventId = UUID.randomUUID().toString();
        String payload = orderEventProducer.serializeOrderCancelled(
                orderId, orderNumber, customerId, productId, quantity, eventId);
        return List.of(orderOutboxService.enqueueInCurrentTransaction(
                eventId, orderId, OrderEventProducer.TOPIC, String.valueOf(orderId), "ORDER_CANCELLED", payload));
    }

    private List<OrderOutboxEvent> enqueueOrderStatusEvent(
            Order order,
            String eventType,
            String paymentReference) {
        if (orderOutboxService == null) {
            orderEventProducer.publishOrderStatusEvent(order, eventType);
            return List.of();
        }
        String eventId = UUID.randomUUID().toString();
        String payload = "ORDER_CONFIRMED".equals(eventType)
                ? orderEventProducer.serializeOrderConfirmed(order, eventId, paymentReference)
                : orderEventProducer.serializeOrderStatusEvent(order, eventType, eventId);
        return List.of(orderOutboxService.enqueueInCurrentTransaction(
                eventId, order.getId(), OrderEventProducer.TOPIC, String.valueOf(order.getId()), eventType, payload));
    }

    private void dispatchOutboxAfterCommit(List<OrderOutboxEvent> events) {
        if (orderOutboxService != null && events != null && !events.isEmpty()) {
            orderOutboxService.dispatchAfterCommit(events);
        }
    }

    private void recomputeInventoryStatusAfterTermination(Order order) {
        if (order.getOrderStatus() != Order.OrderStatus.CANCELLED
                && order.getOrderStatus() != Order.OrderStatus.FAILED) {
            return;
        }
        boolean anyPendingOrReserved = order.getItems().stream()
                .anyMatch(i -> i.getReservationStatus() == OrderItem.ReservationStatus.PENDING
                        || i.getReservationStatus() == OrderItem.ReservationStatus.RESERVED
                        || i.getReservationStatus() == OrderItem.ReservationStatus.CONFIRMED);
        if (anyPendingOrReserved) {
            return;
        }
        boolean anyReleased = order.getItems().stream()
                .anyMatch(i -> i.getReservationStatus() == OrderItem.ReservationStatus.RELEASED);
        if (anyReleased) {
            order.setInventoryStatus(Order.InventoryStatus.RELEASED);
            return;
        }
        boolean anyFailed = order.getItems().stream()
                .anyMatch(i -> i.getReservationStatus() == OrderItem.ReservationStatus.FAILED);
        if (anyFailed) {
            order.setInventoryStatus(Order.InventoryStatus.FAILED);
        }
    }

    private OrderItem findOrderItem(Order order, Long productId) {
        return order.getItems().stream()
                .filter(i -> i.getProductId().equals(productId))
                .findFirst()
                .orElse(null);
    }

    private void enforceOrderOwnership(Order order, AuthenticatedUser currentUser) {
        if (!currentUser.isAdmin() && !order.getCustomerId().equals(currentUser.getUserId())) {
            throw new AccessDeniedException("You are not authorized to access this order");
        }
    }

    private void validatePagination(int page, int size) {
        if (page < 0) {
            throw new InvalidRequestException("Page index must be 0 or greater", "INVALID_PAGINATION");
        }
        if (size < 1 || size > MAX_PAGE_SIZE) {
            throw new InvalidRequestException("Page size must be between 1 and " + MAX_PAGE_SIZE, "INVALID_PAGINATION");
        }
    }

    private Page<OrderDTO> mapPagedOrdersWithBatchItems(Page<Order> orderPage) {
        if (orderPage.isEmpty()) {
            return new PageImpl<>(List.of(), orderPage.getPageable(), orderPage.getTotalElements());
        }
        List<Long> orderIds = orderPage.getContent().stream().map(Order::getId).toList();
        Map<Long, List<OrderItem>> itemsByOrderId = orderItemRepository.findByOrderIdIn(orderIds).stream()
                .collect(Collectors.groupingBy(item -> item.getOrder().getId()));

        List<OrderDTO> dtos = orderPage.getContent().stream()
                .map(order -> mapOrderToDTO(order, itemsByOrderId.getOrDefault(order.getId(), List.of())))
                .toList();
        return new PageImpl<>(dtos, orderPage.getPageable(), orderPage.getTotalElements());
    }

    private String generateOrderNumber() {
        return "ORD-" + UUID.randomUUID().toString().substring(0, 8).toUpperCase();
    }

    private String truncateReason(String reason) {
        if (reason == null) {
            return null;
        }
        return reason.length() <= MAX_REASON_LENGTH ? reason : reason.substring(0, MAX_REASON_LENGTH);
    }

    private CartDTO emptyCartDTO(Long customerId) {
        CartDTO dto = new CartDTO();
        dto.setCustomerId(customerId);
        dto.setCurrency(defaultCurrency);
        dto.setItems(List.of());
        dto.setSubtotal(BigDecimal.ZERO.setScale(2, RoundingMode.HALF_UP));
        dto.setTotalItems(0);
        return dto;
    }

    private CartDTO mapCartToDTO(Cart cart) {
        CartDTO dto = new CartDTO();
        dto.setId(cart.getId());
        dto.setCustomerId(cart.getCustomerId());
        dto.setCurrency(cart.getCurrency() != null ? cart.getCurrency() : defaultCurrency);
        dto.setSubtotal(cart.getSubtotal().setScale(2, RoundingMode.HALF_UP));
        dto.setTotalItems(cart.getTotalItems());
        dto.setItems(cart.getItems().stream().map(item -> {
            CartDTO.CartItemDTO itemDto = new CartDTO.CartItemDTO();
            itemDto.setId(item.getId());
            itemDto.setProductId(item.getProductId());
            itemDto.setProductName(item.getProductName());
            itemDto.setProductSku(item.getProductSku());
            itemDto.setUnitPrice(item.getUnitPrice());
            itemDto.setQuantity(item.getQuantity());
            itemDto.setSubtotal(item.getSubtotal().setScale(2, RoundingMode.HALF_UP));
            itemDto.setImageUrl(item.getImageUrl());
            return itemDto;
        }).toList());
        return dto;
    }

    private OrderDTO mapOrderToDTO(Order order) {
        return mapOrderToDTO(order, order.getItems());
    }

    private OrderDTO mapOrderToDTO(Order order, List<OrderItem> items) {
        OrderDTO dto = new OrderDTO();
        dto.setId(order.getId());
        dto.setOrderNumber(order.getOrderNumber());
        dto.setCustomerId(order.getCustomerId());
        dto.setTotalAmount(order.getTotalAmount());
        dto.setTaxAmount(order.getTaxAmount());
        dto.setShippingAmount(order.getShippingAmount());
        dto.setFinalAmount(order.getFinalAmount());
        dto.setCurrency(order.getCurrency() != null ? order.getCurrency() : defaultCurrency);
        dto.setOrderStatus(order.getOrderStatus());
        dto.setPaymentStatus(order.getPaymentStatus());
        dto.setPaymentClaimStatus(order.getPaymentClaimStatus());
        dto.setInventoryStatus(order.getInventoryStatus());
        dto.setReconciliationStatus(order.getReconciliationStatus());
        dto.setShippingAddress(order.getShippingAddress());
        dto.setFailureReason(order.getFailureReason());
        dto.setCreatedAt(order.getCreatedAt());
        dto.setItems(items.stream().map(item -> {
            OrderDTO.OrderItemDTO itemDto = new OrderDTO.OrderItemDTO();
            itemDto.setId(item.getId());
            itemDto.setProductId(item.getProductId());
            itemDto.setProductName(item.getProductName());
            itemDto.setProductSku(item.getProductSku());
            itemDto.setQuantity(item.getQuantity());
            itemDto.setUnitPrice(item.getUnitPrice());
            itemDto.setSubtotal(item.getSubtotal());
            itemDto.setReservationStatus(item.getReservationStatus());
            return itemDto;
        }).toList());
        return dto;
    }

    private OrderDTO.PaymentClaimSummaryDTO mapPaymentClaimSummary(Order order) {
        OrderDTO.PaymentClaimSummaryDTO summary = new OrderDTO.PaymentClaimSummaryDTO();
        summary.setId(order.getId());
        summary.setOrderNumber(order.getOrderNumber());
        summary.setCustomerId(order.getCustomerId());
        summary.setFinalAmount(order.getFinalAmount());
        summary.setCurrency(order.getCurrency() != null ? order.getCurrency() : defaultCurrency);
        summary.setOrderStatus(order.getOrderStatus().name());
        summary.setPaymentStatus(order.getPaymentStatus().name());
        summary.setPaymentClaimStatus(order.getPaymentClaimStatus().name());
        summary.setPaymentClaimAttemptId(order.getPaymentClaimAttemptId());
        summary.setInventoryStatus(order.getInventoryStatus().name());
        summary.setReconciliationStatus(order.getReconciliationStatus().name());
        return summary;
    }

    static int resolveItemGstRatePercent(
            String sku,
            Long categoryId,
            String categoryName,
            BigDecimal inclusiveUnitPrice) {
        String normalizedSku = sku != null ? sku.trim().toUpperCase(Locale.ROOT) : "";
        if (normalizedSku.startsWith("BK-")) {
            return 0;
        }
        if ("HK-001".equals(normalizedSku) || "TOY-001".equals(normalizedSku) || "TOY-003".equals(normalizedSku)) {
            return 5;
        }
        if ("TOY-002".equals(normalizedSku)
                || normalizedSku.startsWith("ELEC-")
                || normalizedSku.startsWith("SPT-")
                || normalizedSku.startsWith("BEA-")
                || normalizedSku.startsWith("HK-")) {
            return 18;
        }
        String normalizedCategory = categoryName != null ? categoryName.trim().toUpperCase(Locale.ROOT) : "";
        if ((categoryId != null && categoryId == 4L) || "BOOKS".equals(normalizedCategory)) {
            return 0;
        }
        if (normalizedSku.startsWith("CLO-")
                || (categoryId != null && categoryId == 2L)
                || "CLOTHING".equals(normalizedCategory)) {
            // Apparel/footwear <= ₹2,500 pre-GST (₹2,625.00 inclusive @ 5%) qualifies for 5%; above attracts 18%.
            return inclusiveUnitPrice != null && inclusiveUnitPrice.compareTo(APPAREL_5_PCT_INCLUSIVE_CEILING) <= 0
                    ? 5
                    : 18;
        }
        return 18;
    }

    static BigDecimal calculateInclusiveGstAmount(
            List<VerifiedOrderLine> lines,
            BigDecimal totalAmount,
            BigDecimal shippingAmount) {
        long totalPaise = toPaise(totalAmount);
        long shippingPaise = toPaise(shippingAmount);
        if (totalPaise <= 0 || lines.isEmpty()) {
            return BigDecimal.ZERO.setScale(2, RoundingMode.HALF_UP);
        }

        Map<Integer, Long> paiseByRate = new TreeMap<>();
        for (VerifiedOrderLine line : lines) {
            long linePaise = toPaise(line.subtotal());
            if (linePaise > 0) {
                paiseByRate.merge(line.gstRatePercent(), linePaise, Long::sum);
            }
        }
        if (paiseByRate.isEmpty()) {
            return BigDecimal.ZERO.setScale(2, RoundingMode.HALF_UP);
        }

        List<Map.Entry<Integer, Long>> buckets = new ArrayList<>(paiseByRate.entrySet());
        long remainingShippingPaise = shippingPaise;
        long totalTaxPaise = 0L;

        for (int i = 0; i < buckets.size(); i++) {
            int rate = buckets.get(i).getKey();
            long bucketPaise = buckets.get(i).getValue();
            long bucketShippingPaise;
            if (shippingPaise == 0) {
                bucketShippingPaise = 0L;
            } else if (i == buckets.size() - 1) {
                bucketShippingPaise = remainingShippingPaise;
            } else {
                bucketShippingPaise = Math.floorDiv(2L * shippingPaise * bucketPaise + totalPaise, 2L * totalPaise);
                remainingShippingPaise -= bucketShippingPaise;
            }
            if (rate > 0) {
                long inclusiveBucket = bucketPaise + bucketShippingPaise;
                long denominator = 100L + rate;
                totalTaxPaise += Math.floorDiv(2L * inclusiveBucket * rate + denominator, 2L * denominator);
            }
        }
        return BigDecimal.valueOf(totalTaxPaise, 2);
    }

    private static long toPaise(BigDecimal amount) {
        return amount != null
                ? amount.setScale(2, RoundingMode.HALF_UP).movePointRight(2).longValueExact()
                : 0L;
    }

    private record VerifiedOrderLine(
            Long productId,
            String productName,
            String productSku,
            int quantity,
            BigDecimal unitPrice,
            BigDecimal subtotal,
            int gstRatePercent) {}

    private record PersistenceResult(Order savedOrder, OrderDTO replayDto) {}

    private record TxSaveOutcome(Order order, boolean existingReplay) {}
}
