package com.hmdp.internal;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;

@Component
public class MerchantShopGrants {
    private final Map<Long, Set<Long>> shopsByUser = new HashMap<>();

    public MerchantShopGrants(@Value("${hmdp.merchant.grants:${AI_MERCHANT_GRANTS:}}") String grants) {
        if (grants.trim().isEmpty()) {
            return;
        }
        for (String grant : grants.split(",", -1)) {
            String[] pair = grant.trim().split(":", -1);
            if (pair.length != 2 || !pair[0].matches("[1-9][0-9]*") || !pair[1].matches("[1-9][0-9]*")) {
                throw new IllegalArgumentException("AI_MERCHANT_GRANTS must contain comma-separated userId:shopId pairs");
            }
            Long userId = Long.valueOf(pair[0]);
            Long shopId = Long.valueOf(pair[1]);
            shopsByUser.computeIfAbsent(userId, ignored -> new HashSet<>()).add(shopId);
        }
    }

    public boolean permits(Long userId, Long shopId) {
        Set<Long> shops = shopsByUser.get(userId);
        return shops != null && shops.contains(shopId);
    }
}
