package com.hmdp.service;

import com.baomidou.mybatisplus.core.MybatisConfiguration;
import com.baomidou.mybatisplus.core.conditions.Wrapper;
import com.baomidou.mybatisplus.core.metadata.TableInfoHelper;
import com.baomidou.mybatisplus.extension.plugins.pagination.Page;
import com.hmdp.dto.Result;
import com.hmdp.dto.ShopSearchQuery;
import com.hmdp.entity.Shop;
import com.hmdp.mapper.ShopMapper;
import org.apache.ibatis.builder.MapperBuilderAssistant;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.springframework.data.geo.Distance;
import org.springframework.data.geo.GeoResult;
import org.springframework.data.geo.GeoResults;
import org.springframework.data.geo.Point;
import org.springframework.data.redis.connection.RedisGeoCommands;
import org.springframework.data.redis.core.GeoOperations;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.domain.geo.GeoReference;

import java.util.Arrays;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doReturn;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class ShopSearchServiceTest {

    @BeforeAll
    static void initShopTableInfo() {
        // LambdaQueryWrapper resolves column names through MyBatis-Plus TableInfo, which Spring
        // normally initializes when it scans mappers. Unit tests construct the service directly.
        TableInfoHelper.initTableInfo(new MapperBuilderAssistant(new MybatisConfiguration(), ""), Shop.class);
    }

    @Test
    void sortsGeoResultsByDistanceAndAttachesMeters() {
        ShopMapper shopMapper = mock(ShopMapper.class);
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        GeoOperations<String, String> geo = mockGeoOperations(redis);
        Shop far = new Shop().setId(1L).setTypeId(1L).setName("far");
        Shop near = new Shop().setId(2L).setTypeId(1L).setName("near");
        when(shopMapper.selectList(any(Wrapper.class))).thenReturn(Arrays.asList(far, near));
        doReturn(geoResults(
                geoResult("1", 120.0),
                geoResult("2", 30.0)
        )).when(geo).search(
                eq("shop:geo:1"),
                any(GeoReference.class),
                any(Distance.class),
                any(RedisGeoCommands.GeoSearchCommandArgs.class)
        );

        ShopSearchService service = new ShopSearchService(shopMapper, redis);
        ShopSearchQuery query = new ShopSearchQuery();
        query.setTypeId(1L);
        query.setX(120.149993);
        query.setY(30.334229);
        query.setRadiusMeters(1000);
        query.setSortBy("distance");

        Result result = service.search(query);

        assertTrue(result.getSuccess());
        List<Shop> shops = data(result);
        assertEquals(Arrays.asList(2L, 1L), Arrays.asList(shops.get(0).getId(), shops.get(1).getId()));
        assertEquals(30.0, shops.get(0).getDistance(), 0.001);
        assertEquals(120.0, shops.get(1).getDistance(), 0.001);
        assertEquals(2L, result.getTotal());
    }

    @Test
    void paginatesDistanceSortedResultsAfterFiltering() {
        ShopMapper shopMapper = mock(ShopMapper.class);
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        GeoOperations<String, String> geo = mockGeoOperations(redis);
        Shop far = new Shop().setId(1L).setTypeId(1L);
        Shop near = new Shop().setId(2L).setTypeId(1L);
        when(shopMapper.selectList(any(Wrapper.class))).thenReturn(Arrays.asList(far, near));
        doReturn(geoResults(
                geoResult("1", 120.0),
                geoResult("2", 30.0)
        )).when(geo).search(
                anyString(),
                any(GeoReference.class),
                any(Distance.class),
                any(RedisGeoCommands.GeoSearchCommandArgs.class)
        );

        ShopSearchService service = new ShopSearchService(shopMapper, redis);
        ShopSearchQuery query = new ShopSearchQuery();
        query.setTypeId(1L);
        query.setX(120.1);
        query.setY(30.1);
        query.setSortBy("distance");
        query.setCurrent(2);
        query.setSize(1);

        Result result = service.search(query);

        List<Shop> shops = data(result);
        assertEquals(1, shops.size());
        assertEquals(1L, shops.get(0).getId());
        assertEquals(2L, result.getTotal());
    }

    @Test
    void delegatesNonDistanceSortsToTheDatabasePage() {
        ShopMapper shopMapper = mock(ShopMapper.class);
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        Shop shop = new Shop().setId(1L).setTypeId(1L).setScore(48);
        Page<Shop> page = new Page<>(1, 5);
        page.setRecords(Arrays.asList(shop));
        page.setTotal(1);
        doReturn(page).when(shopMapper).selectPage(any(Page.class), any(Wrapper.class));

        ShopSearchService service = new ShopSearchService(shopMapper, redis);
        ShopSearchQuery query = new ShopSearchQuery();
        query.setTypeId(1L);
        query.setSortBy("score");

        Result result = service.search(query);

        assertTrue(result.getSuccess());
        assertEquals(1, data(result).size());
        assertEquals(1L, result.getTotal());
        verify(shopMapper).selectPage(any(Page.class), any(Wrapper.class));
    }

    @Test
    void rejectsDistanceSortWithoutCoordinates() {
        ShopSearchService service = new ShopSearchService(mock(ShopMapper.class), mock(StringRedisTemplate.class));
        ShopSearchQuery query = new ShopSearchQuery();
        query.setTypeId(1L);
        query.setSortBy("distance");

        Result result = service.search(query);

        assertFalse(result.getSuccess());
        assertTrue(result.getErrorMsg().contains("distance"));
    }

    @Test
    void rejectsGeoSearchWithoutTypeIdBecauseGeoKeysArePerType() {
        ShopSearchService service = new ShopSearchService(mock(ShopMapper.class), mock(StringRedisTemplate.class));
        ShopSearchQuery query = new ShopSearchQuery();
        query.setX(120.1);
        query.setY(30.1);
        query.setSortBy("score");

        Result result = service.search(query);

        assertFalse(result.getSuccess());
        assertTrue(result.getErrorMsg().contains("typeId"));
    }

    @Test
    void rejectsUnknownSortAndOutOfRangeScores() {
        ShopSearchService service = new ShopSearchService(mock(ShopMapper.class), mock(StringRedisTemplate.class));

        ShopSearchQuery unknownSort = new ShopSearchQuery();
        unknownSort.setSortBy("popularity");
        assertFalse(service.search(unknownSort).getSuccess());

        ShopSearchQuery badScore = new ShopSearchQuery();
        badScore.setMinScore(5.5);
        assertFalse(service.search(badScore).getSuccess());
    }

    @Test
    void rejectsNonFiniteScoreAndCoordinates() {
        ShopSearchService service = new ShopSearchService(
                mock(ShopMapper.class), mock(StringRedisTemplate.class));

        ShopSearchQuery nanScore = new ShopSearchQuery();
        nanScore.setMinScore(Double.NaN);
        assertFalse(service.search(nanScore).getSuccess());

        ShopSearchQuery infiniteScore = new ShopSearchQuery();
        infiniteScore.setMinScore(Double.POSITIVE_INFINITY);
        assertFalse(service.search(infiniteScore).getSuccess());

        ShopSearchQuery nanX = new ShopSearchQuery();
        nanX.setTypeId(1L);
        nanX.setX(Double.NaN);
        nanX.setY(30.1);
        assertFalse(service.search(nanX).getSuccess());

        ShopSearchQuery infiniteY = new ShopSearchQuery();
        infiniteY.setTypeId(1L);
        infiniteY.setX(120.1);
        infiniteY.setY(Double.NEGATIVE_INFINITY);
        assertFalse(service.search(infiniteY).getSuccess());
    }

    @SuppressWarnings("unchecked")
    private static GeoOperations<String, String> mockGeoOperations(StringRedisTemplate redis) {
        GeoOperations<String, String> geo = mock(GeoOperations.class);
        when(redis.opsForGeo()).thenReturn(geo);
        return geo;
    }

    @SafeVarargs
    private static GeoResults<RedisGeoCommands.GeoLocation<String>> geoResults(
            GeoResult<RedisGeoCommands.GeoLocation<String>>... results
    ) {
        return new GeoResults<>(Arrays.asList(results));
    }

    private static GeoResult<RedisGeoCommands.GeoLocation<String>> geoResult(String id, double meters) {
        return new GeoResult<>(
                new RedisGeoCommands.GeoLocation<>(id, new Point(120.1, 30.1)),
                new Distance(meters)
        );
    }

    @SuppressWarnings("unchecked")
    private static List<Shop> data(Result result) {
        return (List<Shop>) result.getData();
    }
}
