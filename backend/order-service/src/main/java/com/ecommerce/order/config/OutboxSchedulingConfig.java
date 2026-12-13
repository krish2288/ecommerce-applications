package com.ecommerce.order.config;

import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Configuration;
import org.springframework.scheduling.annotation.EnableScheduling;

/**
 * Enables scheduled outbox relay retries without affecting {@code @WebMvcTest} slices.
 */
@Configuration
@EnableScheduling
@ConditionalOnProperty(name = "app.outbox.scheduling-enabled", havingValue = "true", matchIfMissing = true)
public class OutboxSchedulingConfig {
}
