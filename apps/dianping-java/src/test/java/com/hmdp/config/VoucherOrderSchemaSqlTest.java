package com.hmdp.config;

import org.junit.jupiter.api.Test;
import org.springframework.core.io.ClassPathResource;
import org.springframework.util.StreamUtils;

import java.nio.charset.StandardCharsets;

import static org.junit.jupiter.api.Assertions.assertTrue;

class VoucherOrderSchemaSqlTest {

    @Test
    void coldStartSchemaContainsTheUniqueOrderKey() throws Exception {
        String sql = StreamUtils.copyToString(
                new ClassPathResource("db/hmdp.sql").getInputStream(),
                StandardCharsets.UTF_8
        );

        assertTrue(sql.contains(VoucherOrderSchemaMigrator.INDEX_NAME));
        assertTrue(sql.contains(
                "UNIQUE KEY `" + VoucherOrderSchemaMigrator.INDEX_NAME
                        + "` (`user_id`, `voucher_id`)"));
    }

    @Test
    void coldStartSchemaContainsTheDomainEventOutboxTable() throws Exception {
        String sql = StreamUtils.copyToString(
                new ClassPathResource("db/hmdp.sql").getInputStream(),
                StandardCharsets.UTF_8
        );

        assertTrue(sql.contains("CREATE TABLE `" + VoucherOrderSchemaMigrator.OUTBOX_TABLE + "`"));
        assertTrue(sql.contains("PRIMARY KEY (`event_id`)"));
        assertTrue(sql.contains("idx_domain_event_outbox_pending"));
    }
}
