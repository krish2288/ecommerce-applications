package com.ecommerce.order.security;

import org.junit.jupiter.api.Test;
import org.springframework.mock.env.MockEnvironment;

import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class InternalServiceAuthenticationFilterTest {

    @Test
    void prodProfile_requiresNonPlaceholderInternalSecretOfMinimumLength() {
        MockEnvironment prodEnv = new MockEnvironment().withProperty("spring.profiles.active", "prod");
        prodEnv.setActiveProfiles("prod");

        assertThatThrownBy(() -> new InternalServiceAuthenticationFilter("", prodEnv))
                .isInstanceOf(IllegalStateException.class);
        assertThatThrownBy(() -> new InternalServiceAuthenticationFilter("short-secret", prodEnv))
                .isInstanceOf(IllegalStateException.class);
        assertThatThrownBy(() -> new InternalServiceAuthenticationFilter("replace_with_secure_internal_service_secret_placeholder", prodEnv))
                .isInstanceOf(IllegalStateException.class);
        assertThatCode(() -> new InternalServiceAuthenticationFilter("valid-internal-secret-with-at-least-32-chars", prodEnv))
                .doesNotThrowAnyException();
    }

    @Test
    void devProfile_allowsBlankSecretForIsolatedNonInternalUnitTests() {
        MockEnvironment devEnv = new MockEnvironment();
        devEnv.setActiveProfiles("dev");

        assertThatCode(() -> new InternalServiceAuthenticationFilter("", devEnv))
                .doesNotThrowAnyException();
    }
}
