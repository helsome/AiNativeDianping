package com.hmdp.service;

import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.baomidou.mybatisplus.core.metadata.IPage;
import com.baomidou.mybatisplus.extension.plugins.pagination.Page;
import com.hmdp.dto.Result;
import com.hmdp.dto.ShopSearchQuery;
import com.hmdp.entity.Shop;
import com.hmdp.mapper.ShopMapper;
import org.springframework.data.geo.Distance;
import org.springframework.data.geo.GeoResult;
import org.springframework.data.geo.GeoResults;
import org.springframework.data.redis.connection.RedisGeoCommands;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.domain.geo.GeoReference;
import org.springframework.stereotype.Service;

import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

import static com.hmdp.utils.RedisConstants.SHOP_GEO_KEY;

/**
 * Composite shop search used by the TS AI service.
 *
 * <p>When x, y and typeId are supplied the Redis GEO index for that type narrows candidates and
 * supplies meter distances. The database then applies the remaining filters and ordering. Radius
 * search requires typeId because Redis GEO keys are partitioned per shop type.</p>
 */
@Service
public class ShopSearchService {

    public static final int DEFAULT_SIZE = 5;
    public static final int MAX_SIZE = 50;
    public static final int DEFAULT_RADIUS_METERS = 5000;
    public static final int MAX_RADIUS_METERS = 50000;

    private final ShopMapper shopMapper;
    private final StringRedisTemplate stringRedisTemplate;

    public ShopSearchService(ShopMapper shopMapper, StringRedisTemplate stringRedisTemplate) {
        this.shopMapper = shopMapper;
        this.stringRedisTemplate = stringRedisTemplate;
    }

    public Result search(ShopSearchQuery query) {
        ShopSearchQuery filters = query == null ? new ShopSearchQuery() : query;

        int current = filters.getCurrent() == null ? 1 : filters.getCurrent();
        int size = filters.getSize() == null ? DEFAULT_SIZE : filters.getSize();
        if (current < 1) {
            return Result.fail("current 必须大于等于 1");
        }
        if (size < 1 || size > MAX_SIZE) {
            return Result.fail("size 必须在 1 到 " + MAX_SIZE + " 之间");
        }
        if (filters.getMinPrice() != null && filters.getMinPrice() < 0) {
            return Result.fail("minPrice 不能为负数");
        }
        if (filters.getMaxPrice() != null && filters.getMaxPrice() < 0) {
            return Result.fail("maxPrice 不能为负数");
        }
        if (filters.getMinPrice() != null && filters.getMaxPrice() != null
                && filters.getMinPrice() > filters.getMaxPrice()) {
            return Result.fail("minPrice 不能大于 maxPrice");
        }
        if (filters.getMinScore() != null
                && (!Double.isFinite(filters.getMinScore())
                || filters.getMinScore() < 0 || filters.getMinScore() > 5)) {
            return Result.fail("minScore 使用 0-5 星制");
        }

        ShopSearchSort sort;
        try {
            sort = ShopSearchSort.from(filters.getSortBy());
        } catch (IllegalArgumentException e) {
            return Result.fail(e.getMessage());
        }

        boolean geoRequested = filters.getX() != null || filters.getY() != null;
        if (geoRequested && (filters.getX() == null || filters.getY() == null)) {
            return Result.fail("x 与 y 必须同时提供");
        }
        if (geoRequested && !isValidCoordinate(filters.getX(), filters.getY())) {
            return Result.fail("x 必须在 -180 到 180 之间，y 必须在 -90 到 90 之间");
        }
        if (sort == ShopSearchSort.DISTANCE && !geoRequested) {
            return Result.fail("distance 排序需要提供 x 与 y");
        }
        if (geoRequested && filters.getTypeId() == null) {
            return Result.fail("按距离检索需要提供 typeId");
        }

        int radiusMeters = filters.getRadiusMeters() == null ? DEFAULT_RADIUS_METERS : filters.getRadiusMeters();
        if (radiusMeters < 1 || radiusMeters > MAX_RADIUS_METERS) {
            return Result.fail("radiusMeters 必须在 1 到 " + MAX_RADIUS_METERS + " 之间");
        }

        List<Long> candidateIds = null;
        Map<Long, Double> distanceByShopId = null;
        if (geoRequested) {
            GeoResults<RedisGeoCommands.GeoLocation<String>> geoResults = stringRedisTemplate.opsForGeo().search(
                    SHOP_GEO_KEY + filters.getTypeId(),
                    GeoReference.fromCoordinate(filters.getX(), filters.getY()),
                    new Distance(radiusMeters),
                    RedisGeoCommands.GeoSearchCommandArgs.newGeoSearchArgs().includeDistance()
            );
            candidateIds = new ArrayList<>();
            distanceByShopId = new HashMap<>();
            if (geoResults != null) {
                for (GeoResult<RedisGeoCommands.GeoLocation<String>> geoResult : geoResults.getContent()) {
                    Long shopId = parseShopId(geoResult.getContent().getName());
                    if (shopId == null) {
                        continue;
                    }
                    candidateIds.add(shopId);
                    if (geoResult.getDistance() != null) {
                        distanceByShopId.put(shopId, geoResult.getDistance().getValue());
                    }
                }
            }
            if (candidateIds.isEmpty()) {
                return Result.ok(Collections.emptyList(), 0L);
            }
        }

        LambdaQueryWrapper<Shop> wrapper = buildWrapper(filters, candidateIds);
        if (sort == ShopSearchSort.DISTANCE) {
            return searchByDistance(wrapper, distanceByShopId, current, size);
        }
        return searchByDatabaseSort(wrapper, sort, distanceByShopId, current, size);
    }

    private Result searchByDistance(
            LambdaQueryWrapper<Shop> wrapper,
            Map<Long, Double> distanceByShopId,
            int current,
            int size
    ) {
        List<Shop> shops = shopMapper.selectList(wrapper);
        if (shops == null) {
            shops = Collections.emptyList();
        }
        for (Shop shop : shops) {
            shop.setDistance(distanceByShopId == null ? null : distanceByShopId.get(shop.getId()));
        }
        shops.sort((left, right) -> {
            Double leftDistance = left.getDistance();
            Double rightDistance = right.getDistance();
            if (leftDistance == null && rightDistance == null) {
                return compareIds(left, right);
            }
            if (leftDistance == null) {
                return 1;
            }
            if (rightDistance == null) {
                return -1;
            }
            int distanceCompare = Double.compare(leftDistance, rightDistance);
            return distanceCompare != 0 ? distanceCompare : compareIds(left, right);
        });

        long total = shops.size();
        long from = ((long) current - 1) * size;
        if (from >= shops.size()) {
            return Result.ok(Collections.emptyList(), total);
        }
        int fromIndex = (int) from;
        int toIndex = (int) Math.min(from + size, shops.size());
        return Result.ok(new ArrayList<>(shops.subList(fromIndex, toIndex)), total);
    }

    private Result searchByDatabaseSort(
            LambdaQueryWrapper<Shop> wrapper,
            ShopSearchSort sort,
            Map<Long, Double> distanceByShopId,
            int current,
            int size
    ) {
        sort.apply(wrapper);
        Page<Shop> page = new Page<>(current, size);
        IPage<Shop> result = shopMapper.selectPage(page, wrapper);
        List<Shop> records = result.getRecords() == null ? Collections.emptyList() : result.getRecords();
        for (Shop shop : records) {
            shop.setDistance(distanceByShopId == null ? null : distanceByShopId.get(shop.getId()));
        }
        return Result.ok(records, result.getTotal());
    }

    private LambdaQueryWrapper<Shop> buildWrapper(ShopSearchQuery filters, List<Long> candidateIds) {
        LambdaQueryWrapper<Shop> wrapper = new LambdaQueryWrapper<>();
        if (filters.getTypeId() != null) {
            wrapper.eq(Shop::getTypeId, filters.getTypeId());
        }
        if (filters.getArea() != null && !filters.getArea().trim().isEmpty()) {
            wrapper.eq(Shop::getArea, filters.getArea().trim());
        }
        if (filters.getKeyword() != null && !filters.getKeyword().trim().isEmpty()) {
            String keyword = filters.getKeyword().trim();
            wrapper.and(nested -> nested.like(Shop::getName, keyword).or().like(Shop::getAddress, keyword));
        }
        if (filters.getMinPrice() != null) {
            wrapper.ge(Shop::getAvgPrice, filters.getMinPrice());
        }
        if (filters.getMaxPrice() != null) {
            wrapper.le(Shop::getAvgPrice, filters.getMaxPrice());
        }
        if (filters.getMinScore() != null) {
            wrapper.ge(Shop::getScore, (int) Math.round(filters.getMinScore() * 10));
        }
        if (candidateIds != null) {
            wrapper.in(Shop::getId, candidateIds);
        }
        return wrapper;
    }

    private static int compareIds(Shop left, Shop right) {
        if (left.getId() == null && right.getId() == null) {
            return 0;
        }
        if (left.getId() == null) {
            return 1;
        }
        if (right.getId() == null) {
            return -1;
        }
        return Long.compare(left.getId(), right.getId());
    }

    private static Long parseShopId(String value) {
        if (value == null) {
            return null;
        }
        try {
            return Long.valueOf(value);
        } catch (NumberFormatException e) {
            return null;
        }
    }

    private static boolean isValidCoordinate(Double x, Double y) {
        return x != null && y != null
                && Double.isFinite(x) && Double.isFinite(y)
                && x >= -180 && x <= 180
                && y >= -90 && y <= 90;
    }
}
