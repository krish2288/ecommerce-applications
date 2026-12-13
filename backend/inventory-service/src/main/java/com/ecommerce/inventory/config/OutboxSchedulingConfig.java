package com.ecommerce.inventory.config;

import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Configuration;
import org.springframework.scheduling.annotation.EnableScheduling;

/**
 * Enables scheduled inventory outbox recovery without activating scheduling inside {@code @WebMvcTest}.
 */
@Configuration
@EnableScheduling
@ConditionalOnProperty(name = "app.outbox.scheduling-enabled", havingValue = "true", matchIfMissing = true)
public class OutboxSchedulingConfig {
}
