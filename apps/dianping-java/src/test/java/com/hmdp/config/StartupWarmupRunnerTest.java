package com.hmdp.config;

import com.hmdp.entity.Shop;
import com.hmdp.service.IShopService;
import org.junit.jupiter.api.Test;
import org.springframework.data.redis.core.GeoOperations;
import org.springframework.data.redis.core.StringRedisTemplate;

import java.util.Arrays;

import static com.hmdp.utils.RedisConstants.SHOP_GEO_KEY;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class StartupWarmupRunnerTest {

    @Test
    void rebuildsGeoAndDelegatesSeckillReconciliation() {
        IShopService shopService = mock(IShopService.class);
        SeckillCacheReconciler reconciler = mock(SeckillCacheReconciler.class);
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        @SuppressWarnings("unchecked")
        GeoOperations<String, String> geo = mock(GeoOperations.class);
        when(redis.opsForGeo()).thenReturn(geo);
        when(reconciler.reconcile()).thenReturn(1);

        Shop shop = new Shop().setId(101L).setTypeId(1L).setX(120.15).setY(30.33);
        when(shopService.list()).thenReturn(Arrays.asList(shop));

        StartupWarmupRunner runner = new StartupWarmupRunner(shopService, reconciler, redis);
        runner.run(null);

        verify(redis).delete(SHOP_GEO_KEY + 1L);
        verify(geo).add(eq(SHOP_GEO_KEY + 1L), anyList());
        verify(reconciler).reconcile();
    }
}
