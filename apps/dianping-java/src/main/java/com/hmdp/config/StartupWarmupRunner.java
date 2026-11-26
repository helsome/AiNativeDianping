package com.hmdp.config;

import com.hmdp.entity.Shop;
import com.hmdp.service.IShopService;
import lombok.extern.slf4j.Slf4j;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.data.geo.Point;
import org.springframework.data.redis.connection.RedisGeoCommands;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Component;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;

import static com.hmdp.utils.RedisConstants.SHOP_GEO_KEY;

@Slf4j
@Component
public class StartupWarmupRunner implements ApplicationRunner {
    private final IShopService shopService;
    private final SeckillCacheReconciler seckillCacheReconciler;
    private final StringRedisTemplate stringRedisTemplate;

    public StartupWarmupRunner(
            IShopService shopService,
            SeckillCacheReconciler seckillCacheReconciler,
            StringRedisTemplate stringRedisTemplate
    ) {
        this.shopService = shopService;
        this.seckillCacheReconciler = seckillCacheReconciler;
        this.stringRedisTemplate = stringRedisTemplate;
    }

    @Override
    public void run(ApplicationArguments args) {
        int geoCount = warmShopGeo();
        int seckillCount = seckillCacheReconciler.reconcile();
        log.info("Startup warmup complete: geoShops={}, activeSeckillVouchers={}", geoCount, seckillCount);
    }

    private int warmShopGeo() {
        Map<Long, List<Shop>> shopsByType = shopService.list().stream()
                .filter(shop -> shop.getTypeId() != null && shop.getId() != null
                        && shop.getX() != null && shop.getY() != null)
                .collect(Collectors.groupingBy(Shop::getTypeId));
        int warmed = 0;
        for (Map.Entry<Long, List<Shop>> entry : shopsByType.entrySet()) {
            String key = SHOP_GEO_KEY + entry.getKey();
            stringRedisTemplate.delete(key);
            List<RedisGeoCommands.GeoLocation<String>> locations = new ArrayList<>();
            for (Shop shop : entry.getValue()) {
                locations.add(new RedisGeoCommands.GeoLocation<>(
                        shop.getId().toString(),
                        new Point(shop.getX(), shop.getY())
                ));
            }
            if (!locations.isEmpty()) {
                stringRedisTemplate.opsForGeo().add(key, locations);
                warmed += locations.size();
            }
        }
        return warmed;
    }
}
