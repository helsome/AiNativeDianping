package com.hmdp.controller;

import com.hmdp.dto.Result;
import com.hmdp.dto.ShopSearchQuery;
import com.hmdp.service.IShopService;
import com.hmdp.service.ShopSearchService;
import org.junit.jupiter.api.Test;
import org.springframework.test.util.ReflectionTestUtils;

import static org.junit.jupiter.api.Assertions.assertSame;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class ShopControllerTest {

    @Test
    void delegatesCompositeSearchToTheSearchService() {
        ShopSearchService searchService = mock(ShopSearchService.class);
        ShopSearchQuery query = new ShopSearchQuery();
        query.setTypeId(1L);
        Result expected = Result.ok();
        when(searchService.search(query)).thenReturn(expected);
        ShopController controller = new ShopController();
        ReflectionTestUtils.setField(controller, "shopSearchService", searchService);

        Result result = controller.search(query);

        assertSame(expected, result);
        verify(searchService).search(query);
    }
}
