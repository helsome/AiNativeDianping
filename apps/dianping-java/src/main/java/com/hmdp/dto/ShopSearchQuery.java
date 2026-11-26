package com.hmdp.dto;

import lombok.Data;

/**
 * Composite shop search filters bound from GET /shop/search query parameters.
 * minScore uses the public 0-5 star scale and is converted to the database tenths column.
 */
@Data
public class ShopSearchQuery {
    private Long typeId;
    private String area;
    private String keyword;
    private Long minPrice;
    private Long maxPrice;
    private Double minScore;
    private Double x;
    private Double y;
    private Integer radiusMeters;
    private String sortBy;
    private Integer current;
    private Integer size;
}
