package com.hmdp.service;

import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.hmdp.entity.Shop;

public enum ShopSearchSort {
    DISTANCE,
    SCORE,
    SOLD,
    AVG_PRICE;

    public static ShopSearchSort from(String value) {
        if (value == null || value.trim().isEmpty()) {
            return SCORE;
        }
        switch (value.trim()) {
            case "distance":
                return DISTANCE;
            case "score":
                return SCORE;
            case "sold":
                return SOLD;
            case "avgPrice":
                return AVG_PRICE;
            default:
                throw new IllegalArgumentException("sortBy 仅支持 distance|score|sold|avgPrice");
        }
    }

    public void apply(LambdaQueryWrapper<Shop> wrapper) {
        switch (this) {
            case SCORE:
                wrapper.orderByDesc(Shop::getScore);
                break;
            case SOLD:
                wrapper.orderByDesc(Shop::getSold);
                break;
            case AVG_PRICE:
                wrapper.orderByAsc(Shop::getAvgPrice);
                break;
            case DISTANCE:
            default:
                break;
        }
        wrapper.orderByAsc(Shop::getId);
    }
}
