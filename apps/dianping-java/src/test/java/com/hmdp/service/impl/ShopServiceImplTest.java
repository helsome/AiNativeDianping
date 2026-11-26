package com.hmdp.service.impl;

import com.hmdp.entity.Shop;
import com.hmdp.event.DomainEventPublisher;
import com.hmdp.mapper.ShopMapper;
import org.junit.jupiter.api.Test;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.ValueOperations;
import org.springframework.test.util.ReflectionTestUtils;

import java.util.concurrent.TimeUnit;

import static com.hmdp.utils.RedisConstants.CACHE_NULL_TTL;
import static com.hmdp.utils.RedisConstants.CACHE_SHOP_KEY;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.Mockito.doReturn;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class ShopServiceImplTest {

    @Test
    void cachesMissingShopAsEmptyString() {
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        @SuppressWarnings("unchecked")
        ValueOperations<String, String> values = mock(ValueOperations.class);
        when(redis.opsForValue()).thenReturn(values);
        when(values.get(CACHE_SHOP_KEY + 999999L)).thenReturn(null);

        ShopServiceImpl service = org.mockito.Mockito.spy(new ShopServiceImpl());
        ReflectionTestUtils.setField(service, "stringRedisTemplate", redis);
        doReturn(null).when(service).getById(999999L);

        Shop result = service.querywithchuantou(999999L);

        assertNull(result);
        verify(values).set(CACHE_SHOP_KEY + 999999L, "", CACHE_NULL_TTL, TimeUnit.MINUTES);
    }

    @Test
    void treatsExactGeoPageBoundaryAsOutOfRange() {
        assertTrue(ShopServiceImpl.isGeoPageOutOfRange(10, 10));
    }

    @Test
    void updateEvictsCacheAndPublishesShopUpdatedAfterCommit() {
        ShopMapper mapper = mock(ShopMapper.class);
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        DomainEventPublisher publisher = mock(DomainEventPublisher.class);
        when(mapper.updateById(org.mockito.ArgumentMatchers.any(Shop.class))).thenReturn(1);

        ShopServiceImpl service = new ShopServiceImpl();
        ReflectionTestUtils.setField(service, "baseMapper", mapper);
        ReflectionTestUtils.setField(service, "stringRedisTemplate", redis);
        ReflectionTestUtils.setField(service, "domainEventPublisher", publisher);
        Shop shop = new Shop().setId(1L).setName("更新后的店");

        service.update(shop);

        verify(redis).delete(CACHE_SHOP_KEY + 1L);
        verify(publisher).shopUpdated(shop);
    }
}
